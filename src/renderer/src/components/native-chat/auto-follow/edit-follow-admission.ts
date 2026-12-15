import type {
  AgentJournalDiffItem,
  AgentJournalRenderItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { LiveConfirmedEditReceipt } from '../../../../../shared/agent-session/journal/live-confirmed-edit-receipt'

type ConfirmedEditRow = AgentJournalRenderItem & {
  body: AgentJournalDiffItem
  editFollowReceipt: LiveConfirmedEditReceipt
}

function isConfirmedEditRow(row: AgentJournalRenderItem): row is ConfirmedEditRow {
  const receipt = 'editFollowReceipt' in row ? row.editFollowReceipt : undefined
  return (
    row.body.kind === 'diff' &&
    !row.recovered &&
    !row.shortened &&
    !row.body.patch.truncated &&
    receipt !== null &&
    typeof receipt === 'object' &&
    'order' in receipt &&
    'completedAt' in receipt &&
    typeof receipt.order === 'number' &&
    Number.isSafeInteger(receipt.order) &&
    typeof receipt.completedAt === 'number' &&
    Number.isFinite(receipt.completedAt)
  )
}

export function latestConfirmedEdit(
  items: readonly AgentJournalRenderItem[]
): ConfirmedEditRow | undefined {
  let latest: ConfirmedEditRow | undefined
  for (const row of items) {
    if (
      isConfirmedEditRow(row) &&
      (!latest || row.editFollowReceipt.order > latest.editFollowReceipt.order)
    ) {
      latest = row
    }
  }
  return latest
}

export function createEditFollowAdmission() {
  let generation = 0
  let threshold = Number.POSITIVE_INFINITY
  let order = -1

  return {
    arm(now: number) {
      generation++
      threshold = now
      order = -1
    },
    pause() {
      generation++
      threshold = Number.POSITIVE_INFINITY
    },
    admit(completedAt: number, receiptOrder: number): (() => boolean) | null {
      if (!Number.isFinite(completedAt) || completedAt <= threshold || receiptOrder <= order) {
        return null
      }
      const admittedGeneration = generation
      order = receiptOrder
      return () => admittedGeneration === generation && order === receiptOrder
    }
  }
}
