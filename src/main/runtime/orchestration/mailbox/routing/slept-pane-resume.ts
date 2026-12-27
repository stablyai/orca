import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { RuntimeNotifier } from '../../../client/events/runtime-notifier-contract'
import type {
  RestoredPane,
  RestoredPaneTrigger
} from '../../../terminal/recovery/restored-pane-start'

export type SleptPaneResume = {
  /** Only checks the pane can be resumed; starts nothing. */
  prepareOnly?: boolean
  /** A mail wake's attempt id: the resumed process launches under it. */
  launchToken?: string
}

export type SleptPaneResumerHost = {
  mainHoldsPane(worktreeId: string, paneKey: string): boolean
  isGraphReady(): boolean
  getNotifier(): Pick<RuntimeNotifier, 'resumeSleepingAgents'> | null
  startPane(pane: RestoredPane, trigger: RestoredPaneTrigger): Promise<unknown>
}

/** One resume for a slept pane, whatever asked: main starts a pane its layout owns, with or without a
 *  window; the window resumes the rest. */
export class SleptPaneResumer {
  constructor(private readonly host: SleptPaneResumerHost) {}

  /** True when the pane's agent was started, or for `prepareOnly`, when it can be. */
  async resume(worktreeId: string, paneKey: string, opts: SleptPaneResume = {}): Promise<boolean> {
    const pane = parsePaneKey(paneKey)
    if (!pane || !this.host.mainHoldsPane(worktreeId, paneKey)) {
      // Main starts a pane it holds with no window; the window must have restored for the rest.
      if (opts.prepareOnly && !this.host.isGraphReady()) {
        throw new Error('Window is still restoring')
      }
      const resumed = this.host
        .getNotifier()
        ?.resumeSleepingAgents?.(worktreeId, paneKey, opts.prepareOnly, opts.launchToken)
      return (await resumed) === true
    }
    if (opts.prepareOnly) {
      return true
    }
    const target = { worktreeId, tabId: pane.tabId, leafId: pane.leafId }
    const trigger = opts.launchToken ? { launchToken: opts.launchToken } : {}
    // Null when the pane closed meanwhile: there is nothing left to start.
    const started = await this.host.startPane(target, trigger).catch(() => null)
    return started !== null
  }
}
