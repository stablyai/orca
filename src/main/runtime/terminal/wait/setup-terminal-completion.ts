import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { createSetupCompletionScanner } from '../../orchestration/workers/launch/setup-completion-signal'

const MAX_AUTO_CLOSED_SETUPS = 100

export type SetupTerminalCompletionHost = {
  getPtyIdForHandle(handle: string): string | null
  /** The token each setup command prints when it ends; a completed wait consumes it. */
  readonly completionTokens: Pick<Map<string, string>, 'get' | 'delete'>
  readRecentOutput(ptyId: string): string | undefined
  /** The code the host recorded, even when it cannot vouch for it. */
  readRecordedExitCode(ptyId: string): number | null
  subscribeToTerminalData(ptyId: string, listener: (data: string) => void): () => void
  waitForTerminal(
    handle: string,
    options: { condition: 'exit'; signal: AbortSignal; outlivesRenderer: true }
  ): Promise<RuntimeTerminalWait>
}

/** Whether the setup command Orca typed into a terminal is still running, and when it ends. */
export class SetupTerminalCompletion {
  /** Setup terminals that finished with exit 0, kept so a waiter arriving after the tab closed still gets the result. */
  private readonly succeededSetupHandles = new Set<string>()

  constructor(private readonly host: SetupTerminalCompletionHost) {}

  rememberSucceeded(handle: string): void {
    this.succeededSetupHandles.delete(handle)
    this.succeededSetupHandles.add(handle)
    for (const oldest of this.succeededSetupHandles) {
      if (this.succeededSetupHandles.size <= MAX_AUTO_CLOSED_SETUPS) {
        break
      }
      this.succeededSetupHandles.delete(oldest)
    }
  }

  /** Whether the setup Orca typed into this terminal is still running: its completion token is known
   *  (none after a restart) and has not printed. Read-only, so a later completion wait still sees it. */
  isRunning(handle: string): boolean {
    const ptyId = this.host.getPtyIdForHandle(handle)
    const completionToken = ptyId ? this.host.completionTokens.get(ptyId) : undefined
    if (!ptyId || !completionToken) {
      return false
    }
    let completed = false
    createSetupCompletionScanner(completionToken, () => {
      completed = true
    }).scan(this.host.readRecentOutput(ptyId) ?? '')
    return !completed
  }

  async waitForCompletion(
    handle: string,
    signal?: AbortSignal
  ): Promise<{ exitCode: number | null }> {
    if (this.succeededSetupHandles.has(handle)) {
      return { exitCode: 0 }
    }
    // Why: once the window adopts the setup pane, the handle names its leaf, not a pty: record.
    const ptyId = this.host.getPtyIdForHandle(handle)
    if (!ptyId) {
      throw new Error('terminal_handle_stale')
    }
    const completionToken = this.host.completionTokens.get(ptyId)
    const exitAbort = new AbortController()
    return await new Promise<{ exitCode: number | null }>((resolve, reject) => {
      let settled = false
      let unsubscribe: (() => void) | null = null
      const onAbort = (): void => {
        fail(signal?.reason ?? new Error('request_aborted'))
      }
      const cleanup = (): void => {
        unsubscribe?.()
        exitAbort.abort()
        signal?.removeEventListener('abort', onAbort)
      }
      const finish = (exitCode: number | null): void => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        this.host.completionTokens.delete(ptyId)
        resolve({ exitCode })
      }
      const fail = (error: unknown): void => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        reject(error)
      }
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const scanner = completionToken ? createSetupCompletionScanner(completionToken, finish) : null

      if (scanner) {
        unsubscribe = this.host.subscribeToTerminalData(ptyId, scanner.scan)
      }
      // Why: setup can finish before the observer is registered on fast local worktrees.
      const replay = this.host.readRecentOutput(ptyId)
      if (scanner && replay) {
        scanner.scan(replay)
      }
      if (!settled) {
        // Why outlivesRenderer: a window closing or reloading (an app quit) must not read as Setup ending.
        void this.host
          .waitForTerminal(handle, {
            condition: 'exit',
            signal: exitAbort.signal,
            outlivesRenderer: true
          })
          .then((wait) => {
            if (wait.satisfied && wait.condition === 'exit' && wait.status === 'exited') {
              const cause = wait.exitCause?.kind
              // Hosts record 0 next to a close or a signal; without a token, Setup may have ended before.
              const cutShort =
                completionToken !== undefined &&
                (cause === 'operator_close' || cause === 'signaled')
              // Why recorded: a wait hides an unproven code, and that alone must not fail Setup.
              finish(cutShort ? null : this.host.readRecordedExitCode(ptyId))
            }
          })
          .catch(fail)
      }
    })
  }
}
