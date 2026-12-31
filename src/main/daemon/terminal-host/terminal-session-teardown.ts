import { waitForCodexExit } from './codex-exit-wait'
import type { CodexExitWait } from '../protocol/daemon-rpc-contract'
import { mergeClaudeDescendantSnapshots } from '../../claude/child-process/claude-child-tree-snapshot'
import { killWithDescendantSweep } from '../../pty/process-retirement/pty-descendant-termination'
import {
  hangUpPosixPtyRoot,
  shouldHangUpPosixPtyRoot
} from '../../pty/process-retirement/posix-pty-root-hangup'
import {
  IdlePtyTeardownRefusal,
  type PosixIdlePtyGuard
} from '../../pty/process-retirement/idle-pty-teardown-refusal'
import {
  excludeCodexManagedDaemons,
  excludeShellBackgroundJobs
} from '../../pty/process-retirement/pty-shell-job-preservation'
import { terminateShutdownDescendants } from '../sessions/terminal-descendant-shutdown'
import type { Session } from '../sessions/session'
import type { TerminalHostTombstones } from './terminal-host-tombstones'
import { getAliveTerminalHostSession } from './terminal-host-session-access'

export type TerminalKillOptions = {
  codexExitWait?: CodexExitWait
  immediate?: boolean
  idleGuard?: PosixIdlePtyGuard
}

type TeardownOperation = {
  exitWait?: AbortController
  promise: Promise<void>
  immediate: boolean
  rootSignalled: boolean
  rootCompletion: Promise<void>
  session: Session
  descendantVerification: Promise<unknown> | null
  immediatePromise: Promise<void> | null
  /** An automatic end that refuses if work starts; an explicit close joining it must still end the terminal. */
  guarded: boolean
  /** A plain close joined the guarded end; a refusal falls back to the plain close, not a forced one. */
  gracefulJoin: boolean
}

/** Retain teardown ownership across descendant capture, root exit, and Session reaping. */
export class TerminalSessionTeardown {
  private operations = new Map<string, TeardownOperation>()

  constructor(private sessions: ReadonlyMap<string, Session>) {}

  kill(
    sessionId: string,
    { immediate, idleGuard, codexExitWait }: TerminalKillOptions,
    killedTombstones: TerminalHostTombstones
  ): Promise<void> {
    const pending = this.operations.get(sessionId)
    const target = pending?.session ?? this.sessions.get(sessionId)
    if (codexExitWait && target && target.incarnationId !== codexExitWait.incarnation) {
      throw new Error('terminal_pane_owner_changed')
    }
    if (pending) {
      if (codexExitWait && pending.exitWait) {
        return pending.promise
      }
      if (idleGuard || !(immediate || pending.guarded)) {
        return pending.promise
      }
      killedTombstones.record(sessionId)
      if (!immediate) {
        pending.gracefulJoin = true
        return pending.promise
      }
      return this.requestImmediate(sessionId) ?? pending.promise
    }
    const session = getAliveTerminalHostSession(this.sessions, sessionId)
    if (idleGuard) {
      const { verifyIdle } = idleGuard
      idleGuard = {
        ...idleGuard,
        verifyIdle: () => {
          verifyIdle()
          killedTombstones.record(sessionId)
        }
      }
    }
    const killed = this.killSession(
      sessionId,
      session,
      immediate === true,
      idleGuard,
      codexExitWait
    )
    if (!idleGuard) {
      killedTombstones.record(sessionId)
    }
    return Promise.resolve(killed)
  }

  get(sessionId: string): Promise<void> | undefined {
    return this.operations.get(sessionId)?.promise
  }

  /** Wait through rejected teardown work too; callers must recheck the Session’s actual liveness. */
  async settle(sessionId: string): Promise<void> {
    const operation = this.operations.get(sessionId)
    if (operation) {
      await this.waitForOperation(operation)
    }
  }

  isTracked(session: Session): boolean {
    return [...this.operations.values()].some((operation) => operation.session === session)
  }

  requestImmediateAll(): Promise<void>[] {
    return [...this.operations.keys()].flatMap((sessionId) => {
      const pending = this.requestImmediate(sessionId)
      return pending ? [pending] : []
    })
  }

  private async waitForOperation(operation: TeardownOperation): Promise<void> {
    await operation.promise.catch(() => {})
    await operation.descendantVerification?.catch(() => {})
    await operation.rootCompletion.catch(() => {})
  }

  requestImmediate(sessionId: string): Promise<void> | undefined {
    const pending = this.operations.get(sessionId)
    if (pending) {
      pending.exitWait?.abort()
      pending.immediate = true
      if (pending.rootSignalled && pending.session.isAlive) {
        // Escalate even if the snapshot callback already sent a graceful signal in this turn.
        pending.rootCompletion = pending.session.forceKillAndWaitForExit()
      }
    }
    if (!pending) {
      return undefined
    }
    pending.immediatePromise ??= this.settle(sessionId)
    return pending.immediatePromise
  }

  async requestImmediateAndSettleAll(): Promise<void> {
    await Promise.all(this.requestImmediateAll())
  }

  killSession(
    sessionId: string,
    session: Session,
    immediate: boolean,
    idleGuard?: PosixIdlePtyGuard,
    codexExitWait?: CodexExitWait
  ): void | Promise<void> {
    if (!session.launchAgent && !immediate && process.platform === 'win32') {
      // The PTY job would also end `start /b` and GUI children, which a graceful close leaves running.
      if (session.beginTermination()) {
        try {
          session.signalTerminationRoot()
        } catch (error) {
          return Promise.reject(error)
        }
        session.scheduleForceDisposeFallback()
      }
      return
    }
    // Hand-typed agents carry no launch metadata, yet their detached tools outlive the shell's SIGHUP.
    if (!idleGuard && (session.launchAgent || !immediate)) {
      return this.killAfterDescendantSnapshot(sessionId, session, immediate, codexExitWait)
    }
    // Track the async probe so a concurrent create waits instead of treating the terminating ID as absent (#18046).
    return this.track(sessionId, session, immediate, async (entry) => {
      entry.guarded = idleGuard !== undefined
      try {
        await this.forceKillPlainShellSession(sessionId, session, idleGuard)
      } catch (error) {
        if (!(error instanceof IdlePtyTeardownRefusal)) {
          throw error
        }
        // An explicit kill or daemon shutdown joined the guarded operation and can still proceed.
        if (entry.immediatePromise) {
          await this.forceKillPlainShellSession(sessionId, session)
        } else if (entry.gracefulJoin) {
          // Hand the session to the plain-close path, which would otherwise see this entry and wait on itself.
          if (this.operations.get(sessionId) === entry) {
            this.operations.delete(sessionId)
          }
          await this.killAfterDescendantSnapshot(sessionId, session, false)
        } else {
          throw error
        }
      }
    })
  }

  private track(
    sessionId: string,
    session: Session,
    immediate: boolean,
    run: (entry: TeardownOperation) => Promise<void>
  ): Promise<void> {
    const entry: TeardownOperation = {
      promise: Promise.resolve(),
      immediate,
      rootSignalled: false,
      rootCompletion: Promise.resolve(),
      session,
      descendantVerification: null,
      immediatePromise: null,
      guarded: false,
      gracefulJoin: false
    }
    const operation = run(entry)
    entry.promise = operation
    this.operations.set(sessionId, entry)
    const clearOperation = (): void => {
      if (this.operations.get(sessionId) === entry) {
        this.operations.delete(sessionId)
      }
    }
    const settleOperation = (): void => {
      void this.waitForOperation(entry).then(clearOperation, clearOperation)
    }
    void operation.then(settleOperation, settleOperation)
    return operation
  }

  /** Immediate close must reach detached tools even when startup did not identify an agent. */
  private async forceKillPlainShellSession(
    sessionId: string,
    session: Session,
    idleGuard?: PosixIdlePtyGuard
  ): Promise<void> {
    if (!session.beginTermination() && idleGuard) {
      throw new IdlePtyTeardownRefusal('unverifiable')
    }
    const ownsRoot = (): boolean => this.sessions.get(sessionId) === session && session.isAlive
    let hangUpRoot = false
    try {
      await killWithDescendantSweep(session.pid, () => {}, {
        ownsRoot,
        terminateOwnedTree: () => session.terminateOwnedTree(),
        terminateDescendants: (snapshot) =>
          idleGuard
            ? undefined
            : excludeCodexManagedDaemons(snapshot)
                .then((owned) => terminateShutdownDescendants(owned, session.shellIsRootChild))
                .then((verdict) => {
                  hangUpRoot = shouldHangUpPosixPtyRoot(verdict, session.shellIsRootChild)
                }),
        ...(idleGuard && {
          verifySnapshot: (snapshot) => {
            if (!snapshot?.root && session.isAlive) {
              throw new IdlePtyTeardownRefusal('unverifiable')
            }
            if (
              snapshot?.descendants.some(
                ({ pid, zombie }) => !idleGuard.shellPids.has(pid) && !zombie
              )
            ) {
              throw new IdlePtyTeardownRefusal('running_work')
            }
          }
        }),
        awaitEscalation: true
      })
      if (hangUpRoot) {
        await hangUpPosixPtyRoot(
          session.pid,
          () => session.signal('SIGHUP'),
          ownsRoot,
          session.physicalCompletion
        )
      }
      await session.forceKillAndWaitForExit(undefined, idleGuard)
    } catch (error) {
      if (error instanceof IdlePtyTeardownRefusal) {
        session.cancelTermination()
      }
      throw error
    }
  }

  private killAfterDescendantSnapshot(
    sessionId: string,
    session: Session,
    immediate: boolean,
    codexExitWait?: CodexExitWait
  ): void | Promise<void> {
    const pending = this.operations.get(sessionId)
    if (pending) {
      // An immediate join must escalate the pending graceful request.
      pending.immediate ||= immediate
      return pending.promise
    }

    if (!session.beginTermination()) {
      // A graceful sweep may leave the root alive; escalate after its scan has finished.
      if (immediate && session.isAlive && session.isTerminating) {
        return session.forceKillAndWaitForExit()
      }
      return
    }
    if (!immediate) {
      session.scheduleForceDisposeFallback()
    }

    return this.track(sessionId, session, immediate, async (entry) => {
      if (codexExitWait) {
        entry.exitWait = new AbortController()
      }
      const retained =
        codexExitWait && entry.exitWait
          ? await waitForCodexExit(session, codexExitWait, entry.exitWait.signal)
          : undefined
      const sweep = Promise.resolve(
        killWithDescendantSweep(
          session.pid,
          () => {
            // Natural exit can recycle the PID during capture; signal only while this Session still owns a live root.
            if (!session.isAlive) {
              return
            }
            entry.rootSignalled = true
            if (entry.immediate) {
              entry.rootCompletion = session.forceKillAndWaitForExit()
            } else {
              session.signalTerminationRoot()
            }
          },
          {
            // Captured descendants are authoritative only while this exact Session owns the live root.
            ownsRoot: () => this.sessions.get(sessionId) === session && session.isAlive,
            terminateOwnedTree: () => session.terminateOwnedTree(),
            terminateDescendants: (snapshot) => {
              if (retained) {
                snapshot = mergeClaudeDescendantSnapshots(retained, snapshot) ?? snapshot
              }
              entry.descendantVerification = excludeCodexManagedDaemons(
                session.launchAgent || entry.immediate
                  ? snapshot
                  : excludeShellBackgroundJobs(snapshot, session.shellIsRootChild)
              ).then((owned) => terminateShutdownDescendants(owned, session.shellIsRootChild))
              return entry.descendantVerification
            },
            awaitEscalation: () => entry.immediate
          }
        )
      )
      // Requested signals do not prove exit; retain native ownership until OS-confirmed death.
      await sweep
      if (retained && !entry.descendantVerification) {
        entry.descendantVerification = terminateShutdownDescendants(
          retained,
          session.shellIsRootChild
        )
        await entry.descendantVerification
      }
      return entry.rootCompletion
    })
  }
}
