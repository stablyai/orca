import type { NeedsYouItem } from '../../../src/shared/cloud-bots/cloud-bots-conversation-wire'
import type { ReviewDiffResponse } from '../../../src/shared/cloud-bots/cloud-bots-inspect-wire'
import type { RunDetail } from '../../../src/shared/cloud-bots/cloud-bots-run-wire'
import type * as z from 'zod'

// Which of a run's tasks the phone can review before anything is published, the publish approval
// waiting on each, and whether the diff on screen is still the one that approval is bound to. The
// server decides every permission; this only reads what it answered.

export type ReviewDiff = z.infer<typeof ReviewDiffResponse>
type Run = z.infer<typeof RunDetail>

/** A task with committed work to diff: the same rule as the desktop's Changes button. */
export function reviewableTasks(run: Run): Run['tasks'] {
  if (!run.me.capabilities.includes('inspect')) {
    return []
  }
  return run.tasks.filter((task) => {
    if (task.kind === 'readonly') {
      return false
    }
    const workspace = run.workspaces?.find((entry) => entry.taskKey === task.taskKey)
    return Boolean(task.acceptedCommitSha ?? workspace?.workHeadSha)
  })
}

/** The pending publish approval for this task that the caller may decide, if any. */
export function pendingApprovalFor(
  items: readonly NeedsYouItem[] | undefined,
  runId: string,
  taskKey: string
): NeedsYouItem | null {
  return (
    (items ?? []).find(
      (item) =>
        item.runId === runId &&
        item.approval?.kind === 'publish' &&
        item.approval.state === 'pending' &&
        item.approval.taskKey === taskKey &&
        item.actions.includes('approve')
    ) ?? null
  )
}

/** The diff shown is still the one the approval asks about; otherwise it must be reloaded first. */
export function diffMatchesApproval(item: NeedsYouItem, diff: ReviewDiff): boolean {
  const binding = item.approval?.binding
  return Boolean(
    binding && binding.headSha === diff.headSha && binding.diffSha256 === diff.diffSha256
  )
}

export type PatchLineKind = 'add' | 'del' | 'hunk' | 'context'

/** Long patches stop here on a phone; the rest is a tap away on the PR or the desktop. */
export const PATCH_LINES_SHOWN = 400

function lineKind(text: string): PatchLineKind {
  if (text.startsWith('@@')) {
    return 'hunk'
  }
  if (text.startsWith('+')) {
    return 'add'
  }
  return text.startsWith('-') ? 'del' : 'context'
}

export function patchLines(patch: string): {
  lines: { id: number; text: string; kind: PatchLineKind }[]
  more: number
} {
  const all = patch.split('\n')
  const lines = all
    .slice(0, PATCH_LINES_SHOWN)
    .map((text, id) => ({ id, text, kind: lineKind(text) }))
  return { lines, more: Math.max(0, all.length - PATCH_LINES_SHOWN) }
}
