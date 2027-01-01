// The epoch rules of the edge-native director's assign. The host's object
// is its placement: it keeps its assignment epoch across asks and bumps it only when the URL it
// hands out changes (front door <-> edge), so a desktop holding the old epoch gets WRONG_CELL at
// hello and re-asks, and a phone's invite move (which needs a strictly newer epoch) can follow.
// The URL follows the ask's country or the host's DIRECTOR_FRONT_DOOR_HOSTS listing, but changes only
// at an ask that may switch it (`switchable`): a real reconnect, or any ask of a host with no live
// control. A connected desktop also asks about hourly, and only parks a newer epoch from that ask: it
// renews its control at the old one and is refused WRONG_CELL until its lease runs out. A VPN whose
// exit country changes between asks would cause that over and over. So listing or unlisting a host
// hands it the other URL at its next switchable ask, one epoch bump, its devices kept. A
// listed host's URL no longer depends on where it asks from, so it never flips by country. A row a
// legacy push left (no URL recorded) is answered the listed URL at its epoch, with no bump.
import type { StoredAssignment } from './object-store'

// How long a row naming another cell is left to the legacy director before this endpoint takes the
// host back: far longer than a legacy move away (export, push, commit) takes.
export const TAKE_BACK_AFTER_MS = 15 * 60_000

// `switchable` false: the ask of a desktop that may still be connected (director-placement.ts checks).
// Absent (an older Worker version during a staged deploy): as true, the URL follows every ask.
export type DirectorAsk = {
  userId: string
  relayHostId: string
  cellUrl: string
  switchable?: boolean
}

type DirectorAssignPlan =
  // Moving away right now (an export froze it): ask again shortly.
  | { outcome: 'frozen' }
  // The legacy director placed the host on another cell: not this endpoint's to take.
  | { outcome: 'elsewhere' }
  // Another account holds the host: the asker may only claim it (host-relay/host-ownership.ts).
  | { outcome: 'claim'; cellUrl: string }
  // `cellUrl`: the URL to answer and record. `write`: the assignment row to store first (`wipe`: the
  // object's host data is void), or null when the stored row already answers.
  | {
      outcome: 'assign'
      cellUrl: string
      assignmentEpoch: number
      write: null | { wipe: boolean }
    }

export function planDirectorAssign(input: {
  current: StoredAssignment | null
  // The cell URL this endpoint last handed out for the host; undefined when it never answered
  // for it (the row came from a legacy director push).
  handedUrl: string | undefined
  // The URLs still served (edge, front door): a recorded URL outside them is never kept.
  servedUrls: readonly string[]
  // The host holds a live control now.
  connected: boolean
  frozen: boolean
  cellId: string
  ask: DirectorAsk
  // Set once this endpoint is the only director (DIRECTOR_TAKE_BACK): rows naming another cell
  // are then left over from a cell that no longer serves, never a placement still in use.
  takeBack: boolean
  // When the stored row last changed (null: unknown).
  updatedAt: number | null
  now: number
}): DirectorAssignPlan {
  const { current, handedUrl, ask } = input
  const { cellUrl } = ask
  if (input.frozen) {
    return { outcome: 'frozen' }
  }
  // A fresh object: the host's first placement. Leftovers of an unplaced object are void.
  if (!current) {
    return { outcome: 'assign', cellUrl, assignmentEpoch: 1, write: { wipe: true } }
  }
  if (current.relayHostId !== ask.relayHostId) {
    return { outcome: 'elsewhere' }
  }
  if (current.cellId !== input.cellId) {
    // Without take-back the host stays the legacy director's. With it, a row left for long enough
    // is taken back with a newer epoch and none of the object's devices: they are the snapshot
    // exported when the host moved away, and a phone revoked since must not come back. Its phones
    // pair again; a host that kept asking here would otherwise never connect.
    const settled = input.updatedAt !== null && input.now - input.updatedAt >= TAKE_BACK_AFTER_MS
    if (!input.takeBack || !settled) {
      return { outcome: 'elsewhere' }
    }
  }
  // Another account on the same machine (the object is per relayHostId), or one merely naming this
  // host: nothing changes until its desktop proves the host key.
  if (current.userId !== ask.userId) {
    return { outcome: 'claim', cellUrl }
  }
  if (current.cellId !== input.cellId) {
    return {
      outcome: 'assign',
      cellUrl,
      assignmentEpoch: current.assignmentEpoch + 1,
      write: { wipe: true }
    }
  }
  // A legacy push left no record of its URL: record this one; both reach this object.
  if (handedUrl !== undefined && handedUrl !== cellUrl) {
    if (ask.switchable === false && input.connected && input.servedUrls.includes(handedUrl)) {
      return {
        outcome: 'assign',
        cellUrl: handedUrl,
        assignmentEpoch: current.assignmentEpoch,
        write: null
      }
    }
    return {
      outcome: 'assign',
      cellUrl,
      assignmentEpoch: current.assignmentEpoch + 1,
      write: { wipe: false }
    }
  }
  return { outcome: 'assign', cellUrl, assignmentEpoch: current.assignmentEpoch, write: null }
}
