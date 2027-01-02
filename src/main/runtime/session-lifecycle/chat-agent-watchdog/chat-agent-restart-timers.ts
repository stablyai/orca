import type { ChatAgentWatchdogDeps } from './chat-agent-watchdog-types'

/** One pending automatic resume per pane: a new one replaces it. */
export class ChatAgentRestartTimers {
  private readonly cancels = new Map<string, () => void>()

  constructor(private readonly schedule: ChatAgentWatchdogDeps['schedule']) {}

  has(paneKey: string): boolean {
    return this.cancels.has(paneKey)
  }

  set(paneKey: string, run: () => void, delayMs: number): void {
    this.cancel(paneKey)
    const cancel = this.schedule(() => {
      this.cancels.delete(paneKey)
      run()
    }, delayMs)
    this.cancels.set(paneKey, cancel)
  }

  cancel(paneKey: string): void {
    this.cancels.get(paneKey)?.()
    this.cancels.delete(paneKey)
  }
}
