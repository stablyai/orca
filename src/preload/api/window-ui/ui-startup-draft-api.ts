import type { StartupDraftNotPastedEvent } from '../../../shared/agent-launch/contracts/startup-draft-not-pasted'

/** Main's word that an agent's startup draft never reached its prompt. */
export type StartupDraftUiApi = {
  onStartupDraftNotPasted: (callback: (data: StartupDraftNotPastedEvent) => void) => () => void
}
