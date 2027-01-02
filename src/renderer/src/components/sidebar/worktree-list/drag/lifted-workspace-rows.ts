import { NO_LIFTED_ROWS, type LiftedRows } from '@/lib/list-interaction/lifted-virtual-rows'
import { getRenderRowKey, type RenderRow } from '../listing/render-row'
import type { LineageRowProjection } from '../listing/lineage-row-projection'

/** The cards of a multi-card drag that its current target moves. */
export type WorktreeLift = {
  /** Host identities; each card takes its visible children along. */
  identities: readonly string[]
  /** The grabbed card, whose slot stays in the list as the gap; null once it leaves too. */
  slot: string | null
}

export function getLiftedWorkspaceRows(
  rows: readonly RenderRow[],
  projection: LineageRowProjection,
  lift: WorktreeLift | null
): LiftedRows {
  if (!lift) {
    return NO_LIFTED_ROWS
  }
  const { frames, occurrencesByIdentity } = projection
  const forEachRow = (identity: string, visit: (index: number) => void): void => {
    for (const start of occurrencesByIdentity.get(identity) ?? []) {
      for (let index = start; index <= frames[start].end; index += 1) {
        visit(index)
      }
    }
  }
  const inHand = new Set<number>()
  for (const identity of lift.identities) {
    forEachRow(identity, (index) => inHand.add(index))
  }
  if (lift.slot) {
    forEachRow(lift.slot, (index) => inHand.delete(index))
  }
  const lifted = new Map<string, number>()
  for (const index of inHand) {
    // A family's last row also carries the space that closes the parents it leaves behind.
    let space = inHand.has(frames[index].root) ? 0 : frames[index].after
    for (let parent = frames[index].parent; parent !== null; parent = frames[parent].parent) {
      if (!inHand.has(parent) && frames[parent].end === index) {
        space += 7
      }
    }
    lifted.set(getRenderRowKey(rows[index]!), space)
  }
  return lifted
}
