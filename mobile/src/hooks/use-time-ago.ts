import type { Translate } from '../i18n/mobile-i18n'
import {
  displayedAgeMinutes,
  formatElapsedMinutes
} from '../worktree/agent-lineage/agent-row-display'
import { useSharedNowSnapshot } from './use-now'

export function useTimeAgo(
  at: number | null,
  t: Translate,
  intervalMs = 30_000,
  enabled = true
): string | null {
  const minutes = useSharedNowSnapshot(
    intervalMs,
    (now) => (at === null ? null : displayedAgeMinutes(at, now)),
    enabled && at !== null
  )
  return minutes === null ? null : formatElapsedMinutes(minutes, t)
}
