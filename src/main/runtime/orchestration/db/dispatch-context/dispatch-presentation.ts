import type { DispatchContextRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { orchestrationProjectionFacts } from '../../crew/orchestration-projection-facts'
import { isRecentPresentationDispatch } from './presentation-completion-source'

export { isRecentPresentationDispatch }

function presentationAddressKey(column: string, address: string | null): string {
  return `${column}:${address}`
}

/** Active first, otherwise latest per address; an older eligible completion never resurfaces. */
export function listSessionDispatchesForPresentation(
  this: OrchestrationDb,
  now: number,
  sessions?: readonly string[]
): { dispatch: DispatchContextRow; order: number }[] {
  const candidates = [...(orchestrationProjectionFacts(this, now)?.rows() ?? [])]
    .filter(
      (row) =>
        row.assignee_orca_session_id &&
        (!sessions || sessions.includes(row.assignee_orca_session_id))
    )
    .sort((a, b) => a.presentation_order - b.presentation_order)
  const newestActiveOrderBySession = new Map<string, number>()
  const selected = new Map<string, (typeof candidates)[number]>()
  for (const candidate of candidates) {
    // Include handled rows even when a newer non-public row later suppresses their address.
    if (candidate.status === 'pending' || candidate.status === 'dispatched') {
      const session = candidate.assignee_orca_session_id
      if (session) {
        newestActiveOrderBySession.set(
          session,
          Math.max(newestActiveOrderBySession.get(session) ?? 0, candidate.presentation_order)
        )
      }
    }
    const address = presentationAddressKey(
      candidate.assignee_handle ? 'assignee_handle' : 'assignee_orca_session_id',
      candidate.assignee_handle || candidate.assignee_orca_session_id
    )
    const previous = selected.get(address)
    const active = candidate.status === 'pending' || candidate.status === 'dispatched'
    const previousActive = previous?.status === 'pending' || previous?.status === 'dispatched'
    if (
      !previous ||
      (active && !previousActive) ||
      (active === previousActive && candidate.presentation_order > previous.presentation_order)
    ) {
      selected.set(address, candidate)
    }
  }
  const eligible = [...selected].filter(
    ([, candidate]) =>
      candidate.status === 'pending' ||
      candidate.status === 'dispatched' ||
      isRecentPresentationDispatch(candidate, now)
  )
  const latestOrderByAddress = new Map<string, number>()
  for (const [column, active] of [
    ['assignee_handle', true],
    ['assignee_handle', false],
    ['assignee_orca_session_id', false]
  ] as const) {
    const addresses = eligible
      .filter(
        ([, candidate]) =>
          Boolean(candidate.assignee_handle) === (column === 'assignee_handle') &&
          (candidate.status === 'pending' || candidate.status === 'dispatched') === active
      )
      .map(([, candidate]) => candidate[column])
    if (addresses.length === 0) {
      continue
    }
    // Batch native calls, retaining one equality-index seek per selected address.
    const latest = this.db
      .prepare(`SELECT requested.value AS address, (SELECT rowid AS n FROM dispatch_contexts
        WHERE ${column} = requested.value
        ${active ? "AND status IN ('pending', 'dispatched')" : ''}
        ORDER BY rowid DESC LIMIT 1) AS n FROM json_each(?) requested`)
      .all(JSON.stringify(addresses))
    for (const row of latest) {
      if (typeof row.address === 'string' && typeof row.n === 'number') {
        latestOrderByAddress.set(presentationAddressKey(column, row.address), row.n)
      }
    }
  }
  const result: { dispatch: DispatchContextRow; order: number }[] = []
  for (const [address, candidate] of eligible) {
    const { presentation_order, ...dispatch } = candidate
    const active = dispatch.status === 'pending' || dispatch.status === 'dispatched'
    const latest =
      active && !candidate.assignee_handle
        ? newestActiveOrderBySession.get(candidate.assignee_orca_session_id ?? '')
        : latestOrderByAddress.get(address)
    if (latest !== presentation_order) {
      continue
    }
    result.push({ dispatch, order: presentation_order })
  }
  return result
}
