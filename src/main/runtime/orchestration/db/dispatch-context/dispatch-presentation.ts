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
  const visible = new Set<string>()
  for (const [column, active] of [
    ['assignee_handle', true],
    ['assignee_handle', false],
    ['assignee_orca_session_id', false]
  ] as const) {
    const matches = eligible.filter(
      ([, candidate]) =>
        Boolean(candidate.assignee_handle) === (column === 'assignee_handle') &&
        (candidate.status === 'pending' || candidate.status === 'dispatched') === active
    )
    if (matches.length === 0) {
      continue
    }
    // Batch native calls, retaining one equality-index seek per selected address.
    const latest = this.db
      .prepare(`SELECT requested.key AS slot, (SELECT CASE
        WHEN rowid = json_extract(requested.value, '$[1]') THEN 1
        WHEN rowid > json_extract(requested.value, '$[1]') AND status NOT IN ('pending', 'dispatched')
          THEN json_array(assignee_orca_session_id, completed_at)
        END FROM dispatch_contexts
        WHERE ${column} = json_extract(requested.value, '$[0]')
        ${active ? "AND status IN ('pending', 'dispatched')" : ''}
        ORDER BY rowid DESC LIMIT 1) AS latest FROM json_each(?) requested`)
      .all(JSON.stringify(matches.map(([, row]) => [row[column], row.presentation_order])))
    for (const row of latest) {
      const address = matches[Number(row.slot)]?.[0]
      if (address && (row.latest === 1 || hasEligibleReplacement(row.latest, now, sessions))) {
        visible.add(address)
      }
    }
  }
  const result: { dispatch: DispatchContextRow; order: number }[] = []
  for (const [address, candidate] of eligible) {
    const { presentation_order, ...dispatch } = candidate
    const active = dispatch.status === 'pending' || dispatch.status === 'dispatched'
    const shown =
      active && !candidate.assignee_handle
        ? newestActiveOrderBySession.get(candidate.assignee_orca_session_id ?? '') ===
          presentation_order
        : visible.has(address)
    if (!shown) {
      continue
    }
    result.push({ dispatch, order: presentation_order })
  }
  return result
}

function hasEligibleReplacement(
  value: unknown,
  now: number,
  sessions?: readonly string[]
): boolean {
  if (typeof value !== 'string') {
    return false
  }
  const latest: unknown = JSON.parse(value)
  return (
    Array.isArray(latest) &&
    typeof latest[0] === 'string' &&
    latest[0] !== '' &&
    (!sessions || sessions.includes(latest[0])) &&
    typeof latest[1] === 'string' &&
    isRecentPresentationDispatch({ status: 'completed', completed_at: latest[1] }, now)
  )
}
