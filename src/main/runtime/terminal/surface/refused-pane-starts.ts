import { DataAccountError } from '#shared/agent-launch/environment/managed-data-account-resume'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { RestoredPane, StartedPty } from '../recovery/restored-pane-start'

type RefusedStart = { pane: RestoredPane; again: () => Promise<RuntimeTerminalCreate> }

const keyOf = ({ tabId, leafId }: Pick<RestoredPane, 'tabId' | 'leafId'>): string =>
  `${tabId}:${leafId}`

/**
 * First starts an unreadable account refused, as they were asked, for the pane's next start.
 * Memory only: no terminal ran the conversation, so no saved record may claim it.
 */
export class RefusedPaneStarts {
  private readonly byPaneKey = new Map<string, RefusedStart>()

  note(pane: RestoredPane, error: unknown, again: RefusedStart['again']): void {
    if (error instanceof DataAccountError && error.reason === 'unreadable') {
      this.byPaneKey.set(keyOf(pane), { pane, again })
    }
  }

  get isEmpty(): boolean {
    return this.byPaneKey.size === 0
  }

  has(pane: RestoredPane): boolean {
    return this.byPaneKey.has(keyOf(pane))
  }

  /** Null when this pane's first start was not refused. */
  startAgain(pane: RestoredPane): Promise<StartedPty> | null {
    const refused = this.byPaneKey.get(keyOf(pane))
    return refused ? this.run(refused) : null
  }

  dropGone(isGone: (pane: RestoredPane) => boolean): void {
    for (const [paneKey, { pane }] of this.byPaneKey) {
      if (isGone(pane)) {
        this.byPaneKey.delete(paneKey)
      }
    }
  }

  private async run({ pane, again }: RefusedStart): Promise<StartedPty> {
    try {
      const { ptyId, startupCwdFallback } = await again()
      if (!ptyId) {
        throw new Error('terminal_not_started')
      }
      this.byPaneKey.delete(keyOf(pane))
      return { id: ptyId, ...(startupCwdFallback ? { startupCwdFallback: 'workspace-root' } : {}) }
    } catch (error) {
      if (error instanceof DataAccountError && error.reason === 'removed') {
        this.byPaneKey.delete(keyOf(pane))
      }
      throw error
    }
  }
}
