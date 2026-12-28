import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { createSetupCompletionScanner } from '../../orchestration/workers/launch/setup-completion-signal'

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
  /** Kept until the terminal's record goes, so a late or repeated wait still gets the answer. */
  private readonly exitCodes = new Map<string, number>()
  private readonly watches = new Map<string, () => void>()

  constructor(private readonly host: SetupTerminalCompletionHost) {}

  /** Records the exit code when setup prints it, before later output pushes it out of the replay. */
  watch(ptyId: string, completionToken: string): void {
    this.stopWatching(ptyId)
    this.forgetResult(ptyId)
    const scanner = createSetupCompletionScanner(completionToken, (exitCode) => {
      this.stopWatching(ptyId)
      this.exitCodes.set(ptyId, exitCode)
    })
    this.watches.set(ptyId, this.host.subscribeToTerminalData(ptyId, scanner.scan))
    scanner.scan(this.host.readRecentOutput(ptyId) ?? '')
  }

  /** The process ended; a result it already printed stays readable while its pane is open. */
  stopWatching(ptyId: string): void {
    this.watches.get(ptyId)?.()
    this.watches.delete(ptyId)
  }

  forgetResult(ptyId: string): void {
    this.exitCodes.delete(ptyId)
  }

  /** Null when Orca is not tracking a setup run in this terminal. */
  async waitForResult(
    handle: string,
    options: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<RuntimeTerminalWait | null> {
    const ptyId = this.host.getPtyIdForHandle(handle)
    if (!ptyId) {
      throw new Error('terminal_handle_stale')
    }
    if (!this.exitCodes.has(ptyId)) {
      if (!this.watches.has(ptyId)) {
        return null
      }
      const stop = new AbortController()
      const onAbort = (): void => stop.abort(options.signal?.reason)
      options.signal?.addEventListener('abort', onAbort, { once: true })
      if (options.signal?.aborted) {
        onAbort()
      }
      const timer = options.timeoutMs
        ? setTimeout(() => stop.abort(new Error('timeout')), options.timeoutMs)
        : undefined
      try {
        await this.waitForCompletion(handle, stop.signal)
      } finally {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
      }
    }
    const exitCode = this.exitCodes.get(ptyId)
    // The terminal ended first: its own exit code says nothing about setup.
    if (exitCode === undefined) {
      return { handle, condition: 'setup', satisfied: false, status: 'exited', exitCode: null }
    }
    const status = this.host.readRecordedExitCode(ptyId) === null ? 'running' : 'exited'
    return { handle, condition: 'setup', satisfied: true, status, exitCode }
  }

  /** Whether the setup Orca typed into this terminal is still running: its completion token is known
   *  (none after a restart) and has not printed. Read-only, so a later completion wait still sees it. */
  isRunning(handle: string): boolean {
    const ptyId = this.host.getPtyIdForHandle(handle)
    const completionToken = ptyId ? this.host.completionTokens.get(ptyId) : undefined
    if (!ptyId || !completionToken || this.exitCodes.has(ptyId)) {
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
    // Why: once the window adopts the setup pane, the handle names its leaf, not a pty: record.
    const ptyId = this.host.getPtyIdForHandle(handle)
    if (!ptyId) {
      throw new Error('terminal_handle_stale')
    }
    const recorded = this.exitCodes.get(ptyId)
    if (recorded !== undefined) {
      return { exitCode: recorded }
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
