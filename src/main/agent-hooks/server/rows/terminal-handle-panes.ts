import type { EnrichedAgentHookEventPayload } from './status-row-types'

/** Runtime handles survive pane remints; this in-memory index owns no rows. */
export class TerminalHandlePanes {
  private readonly paneKeyByHandle = new Map<string, string>()

  paneKeyOf(terminalHandle: string): string | undefined {
    return this.paneKeyByHandle.get(terminalHandle)
  }

  followRow(
    before: EnrichedAgentHookEventPayload | null | undefined,
    after: EnrichedAgentHookEventPayload | null | undefined
  ): void {
    if (
      before?.terminalHandle &&
      this.paneKeyByHandle.get(before.terminalHandle) === before.paneKey
    ) {
      this.paneKeyByHandle.delete(before.terminalHandle)
    }
    if (after?.terminalHandle) {
      this.paneKeyByHandle.set(after.terminalHandle, after.paneKey)
    }
  }

  clear(): void {
    this.paneKeyByHandle.clear()
  }
}
