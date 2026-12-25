import { parseBotItemEventId } from '../../shared/bots/bot-items'
import type { IdleCandidate } from './bot-active-work'

const IDLE_MEMO_MAX = 500

function parseIdleMemo(raw?: string | null): Map<number, string> {
  try {
    const entries: unknown = raw ? JSON.parse(raw) : []
    const valid = (e: unknown): e is [number, string] =>
      Array.isArray(e) && typeof e[0] === 'number' && typeof e[1] === 'string'
    return Array.isArray(entries) ? new Map(entries.filter(valid)) : new Map()
  } catch {
    return new Map()
  }
}

// Keep writing last-event receipts for older hosts. A comment can advance that ID without starting new work.
function alreadyReminded(item: IdleCandidate, receipt: string | undefined): boolean {
  if (receipt === item.key) {
    return true
  }
  if (!receipt || !item.statusEvent) {
    return false
  }
  const start = parseBotItemEventId(item.statusEvent)
  const end = parseBotItemEventId(item.key)
  const delivered = parseBotItemEventId(receipt)
  return (
    start !== null && end !== null && delivered !== null && start <= delivered && delivered <= end
  )
}

/** Prepare the next receipt for the chat, committing it only when the turn receives the note. */
export function prepareIdleMemo(
  memo: Map<string, Map<number, string>>,
  sessionId: string,
  own: readonly IdleCandidate[],
  recordedIdle?: string | null
): { fresh: number[]; idleKey?: string; given: () => void; unsay: () => void } | null {
  const said = memo.get(sessionId) ?? parseIdleMemo(recordedIdle)
  const fresh = own
    .filter((item) => !alreadyReminded(item, said.get(item.number)))
    .map((item) => item.number)
  if (fresh.length === 0) {
    return null
  }
  const next = new Map([...said, ...own.map((item) => [item.number, item.key] as const)])
  // Keep the longest suffix that fits the persisted context key.
  let suffix = ''
  for (let entries = [...next], i = entries.length - 1; i >= 0; i--) {
    const candidate = JSON.stringify(entries[i]) + (suffix ? `,${suffix}` : '')
    if (candidate.length + 2 > 128) {
      break
    }
    suffix = candidate
  }
  const given = (): void => {
    memo.delete(sessionId)
    memo.set(sessionId, next)
    if (memo.size > IDLE_MEMO_MAX) {
      memo.delete(memo.keys().next().value ?? '')
    }
  }
  const unsay = (): void => {
    const now = memo.get(sessionId)
    if (now) {
      memo.set(
        sessionId,
        new Map([...now].filter(([n, key]) => !fresh.includes(n) || next.get(n) !== key))
      )
    }
  }
  return { fresh, ...(suffix ? { idleKey: `[${suffix}]` } : {}), given, unsay }
}
