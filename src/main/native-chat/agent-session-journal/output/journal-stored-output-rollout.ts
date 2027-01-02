import type { RolloutConfig } from '../../../updater/rollout/rollout-flags'
import { journalRolloutFlagForLaunch, watchJournalRolloutFlag } from '../store/journal-rollout-flag'

const FLAG = 'journal-stored-output-writes'

export function journalStoredOutputWritesForLaunch(config?: RolloutConfig): boolean {
  return journalRolloutFlagForLaunch(FLAG, config)
}

export function watchJournalStoredOutputRollout(
  initial: boolean,
  apply: (enabled: boolean) => void
): () => void {
  return watchJournalRolloutFlag(FLAG, initial, apply)
}
