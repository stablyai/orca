// A paired host's agents can end while this window is out of contact with it (a host restart, or a
// lost connection) without a word reaching this window, and this window keeps the last status it read
// from a terminal's own output until that goes stale. So whenever contact with a host begins again,
// every terminal resident whose evidence is older than that contact is asked about on the host itself.
// Until the host answers it is unconfirmed; one the host proves has left (its pane or PTY gone, or only
// an idle shell in front) is not a resident; one the host vouches for keeps its state only when the
// host's own current state agrees, and even then its old children and activity are not news; any
// other is unconfirmed until the session reports again.
import { agentStatusEvidenceObservedAt } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { HotelSourceSession, HotelState } from './hotel-residents'
import { hotelSessionState } from './hotel-resident-state'

/** A row with no evidence time (title-only) is asked about again this often while it is not shown as
 *  running, so a new agent in the same pane is not hidden behind an old answer. */
export const HOTEL_TITLE_RECHECK_MS = 15_000

/** One stretch of contact with a paired host and when this window first saw it. */
export type HotelHostContact = { id: string; since: number }

/** What the host said about one terminal, and when: an agent runs there in a state the host vouches
 *  for, it has left, or the host cannot say. */
export type HotelHostVerdict =
  | { kind: 'running'; state: 'working' | 'needs-you' | 'idle'; at: number }
  | { kind: 'ended'; at: number }
  | { kind: 'unconfirmed'; at: number }

/**
 * Contact with a host, by the app's own contact marks: its runtime run, the same-runtime return
 * (`hostContactEpoch`) and a new runtime session (`connectionGeneration`). Any change is new contact.
 */
export function hotelHostContactId(status: {
  runtimeId: string
  hostContactEpoch?: number
  connectionGeneration?: number
}): string {
  return `${status.runtimeId}|${status.hostContactEpoch ?? 0}|${status.connectionGeneration ?? 0}`
}

/**
 * Each answering paired host's current contact. A host seen for the first time, or with new contact,
 * starts its clock now; an unchanged map is returned as the same object.
 */
export function noteHotelHostContacts(
  previous: ReadonlyMap<string, HotelHostContact>,
  contactIds: ReadonlyMap<string, string>,
  now: number
): ReadonlyMap<string, HotelHostContact> {
  let next: Map<string, HotelHostContact> | null = null
  for (const [hostId, id] of contactIds) {
    if (previous.get(hostId)?.id !== id) {
      next ??= new Map(previous)
      next.set(hostId, { id, since: now })
    }
  }
  return next ?? previous
}

/** A terminal resident on a paired host whose evidence predates that host's current contact. */
export function hotelReconfirmKey(
  source: Pick<HotelSourceSession, 'hostId' | 'paneKey' | 'chatSessionId' | 'entry'>,
  contacts: ReadonlyMap<string, HotelHostContact>
): string | null {
  const contact = contacts.get(source.hostId)
  // Chats are reported by the host's own session store, not read from terminal output.
  if (
    !contact ||
    source.chatSessionId !== null ||
    parseExecutionHostId(source.hostId)?.kind !== 'runtime'
  ) {
    return null
  }
  // A title-only row carries no evidence time, so it cannot be newer than the contact.
  const observedAt = source.entry ? agentStatusEvidenceObservedAt(source.entry) : 0
  return observedAt < contact.since ? `${source.hostId}|${source.paneKey}|${contact.since}` : null
}

/** Whether the host must be asked about `source` now: never answered, or a title-only row (no
 *  evidence time to tell a new claim from an old one) whose last answer, older than the recheck
 *  interval, does not vouch for what the row shows now (it ended, could not say, or vouched for a
 *  different state). */
export function hotelReconfirmDue(
  source: HotelSourceSession,
  verdict: HotelHostVerdict | undefined,
  now: number
): boolean {
  if (!verdict) {
    return true
  }
  if (source.entry !== null || now - verdict.at < HOTEL_TITLE_RECHECK_MS) {
    return false
  }
  return verdict.kind !== 'running' || !vouchesForSource(verdict, source, now)
}

function hostVouchesFor(vouched: 'working' | 'needs-you' | 'idle', claimed: HotelState): boolean {
  // The host's coarse states vouch only for the same state: "working" does not show that an old
  // background wait still exists.
  return claimed === vouched
}

/** A source whose state the host vouched for, without what that answer did not observe again: its
 *  last tool line, its working mode (background work), and its children (unverifiable until they
 *  report again). */
function withoutPreContactDetail(source: HotelSourceSession): HotelSourceSession {
  if (!source.entry) {
    return source
  }
  const { toolInput: _oldToolLine, workingMode: _oldMode, ...entry } = source.entry
  return { ...source, entry: { ...entry, subagentObservation: 'unverifiable' } }
}

function vouchesForSource(
  verdict: Extract<HotelHostVerdict, { kind: 'running' }>,
  source: HotelSourceSession,
  now: number
): boolean {
  return hostVouchesFor(verdict.state, hotelSessionState(source, now).state)
}

/** Sources as the host has confirmed them: ended ones dropped; unanswered, unconfirmed or contradicted
 *  ones marked reconfirming (shown as unconfirmed until the session reports again). */
export function applyHotelHostVerdicts(
  sources: readonly HotelSourceSession[],
  contacts: ReadonlyMap<string, HotelHostContact>,
  verdicts: ReadonlyMap<string, HotelHostVerdict>,
  now: number
): HotelSourceSession[] {
  const result: HotelSourceSession[] = []
  for (const source of sources) {
    const key = hotelReconfirmKey(source, contacts)
    if (key === null) {
      result.push(source)
      continue
    }
    const verdict = verdicts.get(key)
    if (verdict?.kind === 'ended') {
      continue
    }
    const vouched = verdict?.kind === 'running' && vouchesForSource(verdict, source, now)
    result.push(vouched ? withoutPreContactDetail(source) : { ...source, reconfirming: true })
  }
  return result
}
