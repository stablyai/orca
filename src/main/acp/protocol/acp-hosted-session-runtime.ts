import type { Readable, Writable } from 'node:stream'
import { AcpAgentError, acpAuthRequiredError } from '../transport/acp-errors'
import { AcpSessionRuntime } from './acp-session-runtime'
import type { AcpSessionHost } from '../acp-dialects/acp-hosted-session-dialect'
import type { AcpExtensionRequest, AcpSessionRuntimeOptions } from './acp-session-runtime-options'
import type { AcpSessionStarted, AcpSessionStartOptions } from './acp-session-setup'

// Bounds the wait for a session the agent keeps outside its ACP process.
const SESSION_CLOSE_TIMEOUT_MS = 3_000
// A reopen takes several seconds to name the session a close must end.
const CLOSE_AWAITS_OPEN_MS = 15_000
/** How much longer a close that stopped waiting keeps the process for the open to answer. */
const LATE_OPEN_MS = 120_000

/** Sessions a Stop could not pause; the next process here to open one pauses it first. */
const owedPauses = new Set<string>()

function settledWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const elapsed = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  return Promise.race([work.then(() => true), elapsed]).finally(() => clearTimeout(timer))
}

/** Adds what an agent needs whose sessions outlive or work apart from its ACP process. */
// class-chain-ok: a hosted session adds close and session-host work to the same connection, keeping one ACP runtime per process.
export class AcpHostedSessionRuntime extends AcpSessionRuntime {
  private openedSessionId?: string
  private forked?: string
  private closingSession?: Promise<boolean>
  private sessionEnded = false
  private host?: AcpSessionHost
  private stoppingOwnWork?: Promise<unknown>
  private unwatchFullAccess?: () => void
  private unwatchHandOff?: () => void
  private opening?: Promise<unknown>
  private closeWanted = false
  private readonly extension: AcpExtensionRequest = (method, params) =>
    this.requestExtension(method, params)

  constructor(input: Readable, output: Writable, options: AcpSessionRuntimeOptions = {}) {
    super(input, output, options)
    const { makeRoomForPrompt } = options
    if (makeRoomForPrompt) {
      this.prompts.makeRoom = () => makeRoomForPrompt(this.extension, this.sessionId())
      // The quit detaches a kept agent before anything closes it, and drops what is written after.
      this.unwatchHandOff = options.beforeHandOff?.(() => void this.prompts.withdraw())
    }
  }

  override start(
    options: AcpSessionStartOptions,
    received?: (started: AcpSessionStarted) => void
  ): Promise<AcpSessionStarted> {
    // A reopen that failed would otherwise start a new session, and its host, behind the close.
    if (this.closeWanted) {
      return Promise.reject(new Error('ACP connection is closing'))
    }
    const opened = super.start(options, (session) => {
      this.openedSessionId = session.sessionId
      received?.(session)
    })
    if (this.options.closesSession) {
      this.opening = opened.catch(() => undefined)
    }
    const started =
      owedPauses.size === 0
        ? opened
        : opened.then(async (session) => {
            if (owedPauses.has(session.sessionId)) {
              await this.pause(session.sessionId)
            }
            return session
          })
    void started
      .then((session) => {
        this.openedSessionId = session.sessionId
        this.askOnceFullAccessIsBlocked(session.sessionId)
        return this.options.sessionHost ? this.readSessionHost() : undefined
      })
      .catch(() => undefined)
    return started
  }

  /** A turn already running takes no restart, so the block has to reach its session. */
  private askOnceFullAccessIsBlocked(sessionId: string): void {
    const { askFromNow, onFullAccessBlocked, onDiagnostic } = this.options
    if (!askFromNow || !onFullAccessBlocked || this.closed) {
      return
    }
    this.unwatchFullAccess?.()
    this.unwatchFullAccess = onFullAccessBlocked(() => {
      askFromNow(this.extension, sessionId).catch((error: unknown) => {
        onDiagnostic?.(`The running session was not shown to ask from now on: ${String(error)}`)
      })
    })
  }

  override close(error?: Error): void {
    this.unwatchFullAccess?.()
    super.close(error)
  }

  /** Before each message: the agent may move an idle session to another host. One it can't name is
   *  unknown, never the last one it named, and holds no message back. */
  async readSessionHost(): Promise<void> {
    try {
      this.host = await this.options.sessionHost?.(this.extension, this.sessionId())
    } catch (error) {
      if (this.closed) {
        throw error
      }
      this.host = undefined
    }
  }

  /** Its host may still run the session this connection opened, whether or not the process lives. */
  get promptRetry() {
    return this.prompts.retry
  }

  get leavesSession(): boolean {
    return (
      this.options.endSessionHost !== undefined &&
      (this.started !== undefined || this.openedSessionId !== undefined) &&
      !this.sessionEnded &&
      !this.options.sessionHandedOff?.()
    )
  }

  /** A person's Stop, apart from other cancels: the agent must not start the work again by itself.
   *  Call it before cancelling, so no waiting message resumes what it pauses. */
  stopOwnWork(): void {
    if (!this.options.pauseOwnWork || !this.started) {
      return
    }
    const sessionId = this.sessionId()
    this.stoppingOwnWork = this.prompts.stop().then(() => this.pause(sessionId))
  }

  private async pause(sessionId: string): Promise<void> {
    const { pauseOwnWork, onDiagnostic } = this.options
    try {
      await pauseOwnWork?.(
        (method, params) => this.requestExtension(method, params, SESSION_CLOSE_TIMEOUT_MS),
        sessionId
      )
      owedPauses.delete(sessionId)
    } catch (error) {
      owedPauses.add(sessionId)
      onDiagnostic?.(`The agent's own work was not shown to have paused: ${String(error)}`)
    }
  }

  override prompt(
    ...args: Parameters<AcpSessionRuntime['prompt']>
  ): ReturnType<AcpSessionRuntime['prompt']> {
    const answer = super.prompt(...args)
    const { promptSignedOut } = this.options
    return promptSignedOut
      ? answer.catch(async (error: unknown) => {
          const signedOut =
            error instanceof AcpAgentError &&
            (await promptSignedOut(error, this.extension, this.sessionId()).catch(() => false))
          throw signedOut ? acpAuthRequiredError(error) : error
        })
      : answer
  }

  override async forkSession(sessionId: string, cwd: string): Promise<string> {
    this.forked = await super.forkSession(sessionId, cwd)
    this.openedSessionId = this.forked
    return this.forked
  }

  /** Ends the session this connection opened, which its process's exit would leave running, then the
   *  process. One already gone counts as ended; false means either may still run, and the next close
   *  tries again. A session a daemon keeps stays. */
  protected closeHostedSession(closeProcess: () => Promise<boolean>): Promise<boolean> {
    this.unwatchHandOff?.()
    this.closeWanted ||= this.options.closesSession === true
    // Closing under a prompt that waits for room, or before the resume one already sent is answered,
    // would leave the work paused. Both wait no longer than the session's own close.
    const withdrawn = this.closed ? undefined : this.prompts.withdraw()
    return withdrawn
      ? settledWithin(withdrawn, SESSION_CLOSE_TIMEOUT_MS).then(() =>
          this.endThenClose(closeProcess)
        )
      : this.endThenClose(closeProcess)
  }

  private endThenClose(closeProcess: () => Promise<boolean>): Promise<boolean> {
    const { opening } = this
    if (opening && !this.closed) {
      // A session still opening has no id to end yet, and its host outlives the process.
      const closeOpened = (): Promise<boolean> => {
        this.opening = undefined
        return this.endThenClose(closeProcess)
      }
      return settledWithin(opening, CLOSE_AWAITS_OPEN_MS).then((settled) => {
        if (settled) {
          return closeOpened()
        }
        // Only an id ends its host, so the process stays for a late answer, then goes.
        void settledWithin(opening, LATE_OPEN_MS).then(closeOpened)
        return false
      })
    }
    const ending = this.endingSession()
    return ending ? ending.then(async (ended) => (await closeProcess()) && ended) : closeProcess()
  }

  private endingSession(): Promise<boolean> | undefined {
    const sessionId = this.started?.sessionId ?? this.openedSessionId ?? this.forked
    if (
      !this.options.closesSession ||
      sessionId === undefined ||
      this.options.sessionHandedOff?.()
    ) {
      return this.closingSession
    }
    this.closingSession ??= this.endSession(sessionId).then((ended) => {
      this.sessionEnded = ended
      if (!ended) {
        this.closingSession = undefined
      }
      return ended
    })
    return this.closingSession
  }

  private async endSession(sessionId: string): Promise<boolean> {
    const { endSessionHost, onDiagnostic } = this.options
    // A closed session takes no more requests, and reopens with whatever was still running.
    await this.stoppingOwnWork
    const closed =
      !this.closed &&
      (await this.peer
        .request('session/close', { sessionId }, { timeoutMs: SESSION_CLOSE_TIMEOUT_MS })
        .then(
          () => true,
          () => false
        ))
    if (closed) {
      return true
    }
    if (!endSessionHost) {
      return false
    }
    try {
      await endSessionHost(sessionId, this.host)
      return true
    } catch (error) {
      onDiagnostic?.(`The session's host was not shown to have ended: ${String(error)}`)
      return false
    }
  }
}
