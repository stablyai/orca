import type { Readable, Writable } from 'node:stream'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { errorMessage } from '#shared/errors/error-message'
import { AcpAgentError, acpAuthRequiredError } from '../transport/acp-errors'
import { AcpSessionRuntime } from './acp-session-runtime'
import type { AcpSessionHost } from '../acp-dialects/acp-hosted-session-dialect'
import type { AcpExtensionRequest, AcpSessionRuntimeOptions } from './acp-session-runtime-options'
import type { AcpSessionStarted, AcpSessionStartOptions } from './acp-session-setup'
import type { AcpPromptRequest } from './acp-prompt-request'

// Bounds the wait for a session the agent keeps outside its ACP process.
const SESSION_CLOSE_TIMEOUT_MS = 3_000
// A reopen takes several seconds to name the session a close must end.
const CLOSE_AWAITS_OPEN_MS = 15_000
/** How much longer a close that stopped waiting keeps the process for the open to answer. */
const LATE_OPEN_MS = 120_000

/** Sessions a Stop could not pause; the next process here to open one pauses it first. */
const owedPauses = new Set<string>()

function sameAcpSessionHost(
  left: AcpSessionHost | undefined,
  right: AcpSessionHost | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  const leftKeys = Object.keys(left)
  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every((key) => Object.is(left[key], right[key]))
  )
}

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
  /** The host the host-bound caller check was last refreshed for successfully. */
  private boundHost?: AcpSessionHost
  private makingRoom?: Promise<void>
  private stoppingOwnWork?: Promise<unknown>
  private confirmingOwnWork?: Promise<boolean>
  private unwatchFullAccess?: () => void
  private unwatchHandOff?: () => void
  private opening?: Promise<unknown>
  private closeWanted = false
  private sessionCloseStarted = false
  private readonly extension: AcpExtensionRequest = (method, params) =>
    this.requestExtension(method, params)

  constructor(input: Readable, output: Writable, options: AcpSessionRuntimeOptions = {}) {
    super(input, output, options)
    const { makeRoomForPrompt } = options
    if (makeRoomForPrompt) {
      this.prompts.makeRoom = async (mayPause, signal) => {
        let awaited: Promise<unknown> | undefined
        while (this.stoppingOwnWork && this.stoppingOwnWork !== awaited) {
          awaited = this.stoppingOwnWork
          await waitForPromiseWithSignal(awaited, signal).catch(() => undefined)
          if (!mayPause()) {
            return undefined
          }
        }
        if (!mayPause()) {
          return undefined
        }
        const making = makeRoomForPrompt(this.extension, this.sessionId(), mayPause)
        const settled = making.then(
          () => undefined,
          () => undefined
        )
        this.makingRoom = settled
        return making.finally(() => {
          if (this.makingRoom === settled) {
            this.makingRoom = undefined
          }
        })
      }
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
            if (owedPauses.has(session.sessionId) && !(await this.pause(session.sessionId))) {
              throw new Error(
                'The agent did not confirm that it paused its stopped work; this session cannot accept sends'
              )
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
        const reason = `Full access was blocked, but the running session did not switch to asking: ${String(error)}`
        onDiagnostic?.(reason)
        // A running turn must not keep Full access after the team blocked it.
        this.stopOwnWork()
        void this.cancel().catch(() => undefined)
        void this.close(new Error(reason))
      })
    })
  }

  override close(error?: Error): void {
    this.unwatchFullAccess?.()
    super.close(error)
  }

  /** Before each message: the agent may move an idle session to another host. One it can't name is
   *  unknown, never the last one it named, and holds no message back. Host-bound caller checks move
   *  with it and fail closed while the host is unknown. */
  async readSessionHost(): Promise<void> {
    let next: AcpSessionHost | undefined
    try {
      next = await this.options.sessionHost?.(this.extension, this.sessionId())
    } catch (error) {
      if (this.closed) {
        throw error
      }
      this.host = undefined
      // A caller binding may have been installed independently since the last read; invalidate it
      // even when no earlier host was known.
      await this.notifySessionHostChanged(undefined)
      this.boundHost = undefined
      return
    }
    this.host = next
    if (next === undefined) {
      // Unknown never means "keep the old binding", including for independently published bindings.
      await this.notifySessionHostChanged(undefined)
      this.boundHost = undefined
      return
    }
    if (!sameAcpSessionHost(this.boundHost, next)) {
      await this.notifySessionHostChanged(next)
      // Only a successful refresh marks this host as bound; a failure retries on the next read.
      this.boundHost = next
    }
  }

  private async notifySessionHostChanged(host: AcpSessionHost | undefined): Promise<void> {
    try {
      await this.options.onSessionHostChanged?.(host)
    } catch (error) {
      this.options.onDiagnostic?.(
        `The session host binding could not be refreshed: ${errorMessage(error)}`
      )
      throw error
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
    // Retain the pause obligation immediately so a close deadline cannot drop it before pause runs.
    owedPauses.add(sessionId)
    const prior = this.stoppingOwnWork
    const making = this.makingRoom
    const stopped = this.prompts.stop()
    // Serialize with any in-flight prompt pause or earlier Stop so two pause RPCs never overlap on one goal.
    this.stoppingOwnWork = Promise.all([prior, making, stopped]).then(() => {
      if (this.closed || this.sessionCloseStarted) {
        return
      }
      return this.pause(sessionId)
    })
  }

  trackGoalStopRecovery(...args: Parameters<AcpPromptRequest['trackGoalStopRecovery']>): void {
    this.prompts.trackGoalStopRecovery(...args)
  }

  confirmOwnWorkStopped(
    id: string,
    isCurrent: () => boolean,
    holdSends: () => Promise<void>
  ): Promise<boolean> {
    const stopping = this.stoppingOwnWork
    const deadline = performance.now() + SESSION_CLOSE_TIMEOUT_MS
    const current = () =>
      this.stoppingOwnWork === stopping &&
      this.confirmingOwnWork === confirmation &&
      !this.closeWanted &&
      !this.closed &&
      isCurrent()
    const confirmation: Promise<boolean> = Promise.resolve()
      .then(() =>
        this.prompts.confirmOwnWorkStopped(
          id,
          (method, params) => {
            const remaining = Math.ceil(deadline - performance.now())
            if (!current() || remaining <= 0) {
              throw new Error('ACP Stop confirmation ended')
            }
            return this.requestExtension(method, params, remaining)
          },
          current,
          holdSends
        )
      )
      .catch((error: unknown) => {
        this.options.onDiagnostic?.(`The agent's stopped work was not confirmed: ${String(error)}`)
        return false
      })
    this.confirmingOwnWork = confirmation
    return confirmation
  }

  private async pause(sessionId: string): Promise<boolean> {
    const { pauseOwnWork, onDiagnostic } = this.options
    if (this.closed || this.sessionCloseStarted) {
      owedPauses.add(sessionId)
      return false
    }
    try {
      await pauseOwnWork?.((method, params) => {
        // Never issue a late pause RPC after session/close has started.
        if (this.closed || this.sessionCloseStarted) {
          throw new Error('ACP session close started before pause completed')
        }
        return this.requestExtension(method, params, SESSION_CLOSE_TIMEOUT_MS)
      }, sessionId)
      // Only a pause that finished before session/close started discharges the obligation.
      if (!this.closed && !this.sessionCloseStarted) {
        owedPauses.delete(sessionId)
        return true
      }
      owedPauses.add(sessionId)
      return false
    } catch (error) {
      owedPauses.add(sessionId)
      onDiagnostic?.(`The agent's own work was not shown to have paused: ${String(error)}`)
      return false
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
    // Give withdrawal and a pending Stop one shared window before sending session/close.
    const withdrawn = this.closed ? undefined : this.prompts.withdraw()
    const stopping = this.closed ? undefined : this.stoppingOwnWork
    const confirming = this.closed ? undefined : this.confirmingOwnWork
    return withdrawn || stopping || confirming
      ? settledWithin(
          Promise.all([withdrawn, stopping, confirming]),
          SESSION_CLOSE_TIMEOUT_MS
        ).then(() => this.endThenClose(closeProcess))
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
    this.sessionCloseStarted = true
    this.prompts.sealRestoration()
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
