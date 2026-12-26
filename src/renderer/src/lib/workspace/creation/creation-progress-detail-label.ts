import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  getCreationProgressLabel as getUpstreamCreationProgressLabel,
  getVisibleCheckoutProgress,
  type PendingWorktreeCreation
} from './pending-worktree-creation'

// Why its own module: upstream keeps pending-worktree-creation.ts at max-lines, so the step main
// reports within the creating phase (a Perforce copy's stages) is put in front of its label here.

/** The in-progress label, with main's step detail while the workspace itself is being created. */
export function getCreationProgressLabel(
  entry: Parameters<typeof getUpstreamCreationProgressLabel>[0] &
    Pick<PendingWorktreeCreation, 'progressDetail'>,
  t: Translate = translate
): string {
  // Checkout progress outranks the detail, as it does every other creating-phase label.
  if (entry.progressDetail && entry.phase === 'creating' && !getVisibleCheckoutProgress(entry)) {
    return entry.progressDetail
  }
  return getUpstreamCreationProgressLabel(entry, t)
}
