import type { TuiAgent } from '../catalog/tui-agent'

/** Launch text main was to put into an agent that never landed: a window tab's draft, or a created
 *  workspace's draft or prompt withheld once its caller was refused. */
export type StartupDraftNotPastedEvent = {
  worktreeId: string
  tabId: string
  agent: TuiAgent
  /** A prompt that was to be submitted, where absent names the notes left in a composer. */
  submitted?: boolean
}
