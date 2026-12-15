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

export function createEditFollowAdmission(
  sessionId: string,
  readOrder: (sessionId?: string) => Promise<number>
) {
  let barrier: Promise<number> | null = null
  let order = 0

  return {
    arm() {
      // The main process orders completions before buffering. Wall clocks can move backwards.
      barrier = readOrder().catch(() => Number.POSITIVE_INFINITY)
    },
    pause() {
      barrier = null
    },
    async admit(
      receipt: LiveConfirmedEditReceipt,
      verifyPath: () => Promise<boolean>
    ): Promise<(() => boolean) | null> {
      const armed = barrier
      if (!armed || receipt.order <= order) {
        return null
      }
      order = receipt.order
      const current = () => barrier === armed && order === receipt.order
      // A newer confirmation can still be in transit to this renderer.
      const latest = async () =>
        current() && (await readOrder(sessionId)) === receipt.order && current()
      if (receipt.order <= (await armed) || !(await latest())) {
        return null
      }
      return (await verifyPath()) && (await latest()) ? current : null
    }
  }
}
