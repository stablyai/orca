import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import type { JournalFirstSubmittedPrompt } from '../../native-chat/agent-session-journal/chat-reads/journal-domain-first-submitted-prompt'

export type NativeFirstMessageLookup =
  | { kind: 'found'; prompt: string; submittedAt: number }
  | { kind: 'none' }
  /** A session hit the scan bound or cannot be read by this build: no earliest message can be
   *  certified, so name from changes. */
  | { kind: 'incomplete' }
  /** A read failed or the scan was abandoned. */
  | { kind: 'unreadable' }

export type NativeFirstMessageReads = {
  listSessions: () => Promise<{ sessionIds: string[]; hasUnreadable: boolean }>
  readFirst: (sessionId: string, sinceMs: number) => Promise<JournalFirstSubmittedPrompt>
}

type PhysicalRead = {
  promise: Promise<NativeFirstMessageLookup>
  /** Each joined attempt's liveness; the scan continues only while one still wants the result. */
  wanters: Set<() => boolean>
}

// Leases outlive a logical timeout until the physical read settles, so expiries cannot pile up reads.
const physicalReads = new Map<string, PhysicalRead>()
export const MAX_NATIVE_FIRST_MESSAGE_READS = 2
const permits = new PrioritySemaphore(MAX_NATIVE_FIRST_MESSAGE_READS)

/** Joins a draining read for the same incarnation before applying feature-wide capacity. */
export function leaseNativeFirstMessageRead(
  incarnation: string,
  wanted: () => boolean,
  read: (stillWanted: () => boolean) => Promise<NativeFirstMessageLookup>,
  signal: AbortSignal,
  priority = 0
): Promise<NativeFirstMessageLookup> {
  const draining = physicalReads.get(incarnation)
  if (draining) {
    draining.wanters.add(wanted)
    return draining.promise
  }
  const wanters = new Set([wanted])
  const stillWanted = () => [...wanters].some((isWanted) => isWanted())
  const run = async (): Promise<NativeFirstMessageLookup> => {
    const release = await permits.acquire(priority, signal)
    try {
      return stillWanted() ? await read(stillWanted) : { kind: 'unreadable' }
    } finally {
      release()
    }
  }
  const entry: PhysicalRead = {
    wanters,
    promise: run().catch((): NativeFirstMessageLookup => ({ kind: 'unreadable' }))
  }
  physicalReads.set(incarnation, entry)
  void entry.promise.finally(() => {
    if (physicalReads.get(incarnation) === entry) {
      physicalReads.delete(incarnation)
    }
  })
  return entry.promise
}

type Candidate = { prompt: string; submittedAt: number; sequence: number; sessionId: string }

/** Order: submission time, then item sequence; session id only makes an exact tie deterministic. */
function precedes(left: Candidate, right: Candidate): boolean {
  if (left.submittedAt !== right.submittedAt) {
    return left.submittedAt < right.submittedAt
  }
  if (left.sequence !== right.sequence) {
    return left.sequence < right.sequence
  }
  return left.sessionId < right.sessionId
}

/** The earliest qualifying native-chat message of the workspace, one point read at a time. */
export async function readNativeFirstMessage(
  reads: NativeFirstMessageReads,
  sinceMs: number,
  stillWanted: () => boolean = () => true
): Promise<NativeFirstMessageLookup> {
  const { sessionIds, hasUnreadable } = await reads.listSessions()
  if (hasUnreadable) {
    return { kind: 'incomplete' }
  }
  let earliest: Candidate | null = null
  for (const sessionId of sessionIds) {
    // Abandoned: submit no further reads, and never report a partial scan as complete.
    if (!stillWanted()) {
      return { kind: 'unreadable' }
    }
    const first = await reads.readFirst(sessionId, sinceMs)
    if (first.kind === 'incomplete') {
      return { kind: 'incomplete' }
    }
    if (first.kind === 'found') {
      const candidate = { ...first, sessionId }
      if (!earliest || precedes(candidate, earliest)) {
        earliest = candidate
      }
    }
  }
  return earliest
    ? { kind: 'found', prompt: earliest.prompt, submittedAt: earliest.submittedAt }
    : { kind: 'none' }
}
