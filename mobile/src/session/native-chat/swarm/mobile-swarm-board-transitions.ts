import type {
  AntigravitySwarmMessagesResult,
  AntigravitySwarmReadResult,
  AntigravitySwarmStreamEvent,
  SwarmSnapshot
} from '../../../../../src/shared/antigravity-swarm/antigravity-swarm-types'
import { applyMobileSwarmDelta, prependMobileEarlierMessages } from './mobile-swarm-board-model'

export async function runMobilePendingFlag(
  setPending: (value: boolean) => void,
  task: () => Promise<void>,
  shouldClear: () => boolean = () => true
): Promise<void> {
  setPending(true)
  try {
    await task()
  } catch {
    // Domain errors are recorded by the caller inside task.
  } finally {
    if (shouldClear()) {
      setPending(false)
    }
  }
}

export async function loadMobileEarlierMessagesPages(args: {
  fromSeq?: number
  isCurrent: () => boolean
  getSnapshot: () => SwarmSnapshot | null
  readPage: (cursor: SwarmSnapshot) => Promise<AntigravitySwarmMessagesResult | null>
  commitSnapshot: (next: SwarmSnapshot) => void
  onStale: () => Promise<void>
}): Promise<void> {
  let cursor = args.getSnapshot()
  while (args.isCurrent() && cursor && cursor.messagesOffset > 0 && cursor.messages.length > 0) {
    const result = await args.readPage(cursor)
    if (!args.isCurrent() || !result?.ok) {
      return
    }
    if (result.stale) {
      await args.onStale()
      return
    }
    if (result.notFound) {
      return
    }
    const latest = args.getSnapshot()
    if (!latest || latest.rosterKey !== result.rosterKey) {
      return
    }
    const next = prependMobileEarlierMessages(latest, result)
    args.commitSnapshot(next)
    if (
      args.fromSeq === undefined ||
      next.messagesOffset >= latest.messagesOffset ||
      next.messagesOffset <= 0 ||
      (next.messages[0]?.seq ?? 0) <= args.fromSeq
    ) {
      return
    }
    cursor = next
  }
}

export function applyMobileSwarmReadResult(
  result: AntigravitySwarmReadResult,
  current: SwarmSnapshot | null,
  commitSnapshot: (next: SwarmSnapshot | null) => void,
  setError: (error: string | null) => void
): void {
  if (!result.ok) {
    if (result.error === 'session_not_found' || result.error === 'unsupported_location') {
      commitSnapshot(null)
      setError(null)
    } else {
      setError(result.error)
    }
    return
  }
  setError(null)
  if (result.status === 'none') {
    commitSnapshot(null)
  } else if (result.status === 'snapshot' && result.snapshot) {
    commitSnapshot(result.snapshot)
  } else if (result.status === 'delta' && result.delta) {
    if (current && current.rosterKey === result.delta.rosterKey) {
      commitSnapshot(applyMobileSwarmDelta(current, result.delta))
    }
  }
}

export function applyMobileSwarmStreamEvent(
  event: AntigravitySwarmStreamEvent,
  current: SwarmSnapshot | null,
  commitSnapshot: (next: SwarmSnapshot | null) => void,
  setError: (error: string | null) => void,
  requestFullRead: () => void
): void {
  if (event.type === 'none') {
    commitSnapshot(null)
    setError(null)
  } else if (event.type === 'snapshot') {
    commitSnapshot(event.snapshot)
    setError(null)
  } else if (event.type === 'delta') {
    if (current && current.rosterKey === event.rosterKey) {
      commitSnapshot(applyMobileSwarmDelta(current, event.delta))
    } else {
      requestFullRead()
    }
    setError(null)
  } else if (event.reason === 'session_not_found' || event.reason === 'unsupported_location') {
    commitSnapshot(null)
    setError(null)
  } else {
    setError(event.reason)
  }
}
