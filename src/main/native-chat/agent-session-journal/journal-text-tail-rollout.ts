import type { RolloutConfig } from '../../updater/rollout/rollout-flags'
import {
  journalRolloutFlagForLaunch,
  loadJournalRolloutConfig,
  watchJournalRolloutFlag
} from './journal-rollout-flag'

const FLAG = 'journal-text-tail-writes'

export function loadJournalTextTailRollout(): Promise<void> {
  return loadJournalRolloutConfig()
}

export function journalTextTailWritesForLaunch(config?: RolloutConfig): boolean {
  return journalRolloutFlagForLaunch(FLAG, config)
}

export function watchJournalTextTailRollout(
  initial: boolean,
  apply: (enabled: boolean) => void
): () => void {
  return watchJournalRolloutFlag(FLAG, initial, apply)
}
