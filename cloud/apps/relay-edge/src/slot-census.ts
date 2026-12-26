// What a full host's slots are doing: how long each side of a splice has said nothing, and which
// slot a device may take back from itself (host-relay/phone-slots.ts).
//
// The edge cannot ask a phone whether it is alive: a splice carries only end-to-end encrypted frames,
// and the runtime offers no ping a hibernating object could send. A phone that only watches a busy
// host also sends nothing for minutes. Most clients probe a silent host after 15-60 s, but Android
// 0.0.30-0.0.64 and a phone's shared-agent links never do, so a splice silent both ways can still be
// live. Taking it back is safe because only its own device may, and a device dials again only to
// replace the connection it had.
import type { Conn } from './host-relay/host-connections'
import type { CredentialReservation } from './edge-backend'
import type { GuardAttachment } from './splice-state'

// Ages, not times: the splice and host objects run on different machines. null = unknown.
export type SlotDetail = {
  ageMs: number | null
  phoneSilentMs: number | null
  hostSilentMs: number | null
}

// Kept on the socket's attachment, written with its byte counters, so it costs no write of its own.
export function noteHeard(guard: GuardAttachment, now: number): void {
  guard.heardAt = now
  guard.heardFrames = guard.sentFrames
}

// A version without these fields keeps heardAt but counts on, so a heardFrames that lags sentFrames
// means the socket spoke after heardAt: unknown, never silent.
export function silentMs(guard: GuardAttachment | null | undefined, now: number): number | null {
  if (!guard) {
    return null
  }
  if (guard.heardAt !== undefined && guard.heardFrames === guard.sentFrames) {
    return Math.max(0, now - guard.heardAt)
  }
  if (guard.openedAt !== undefined && !guard.sentFrames) {
    return Math.max(0, now - guard.openedAt)
  }
  return null
}

export function bothSilent(slot: SlotDetail | undefined, thresholdMs: number): boolean {
  if (!slot || slot.phoneSilentMs === null || slot.hostSilentMs === null) {
    return false
  }
  return Math.min(slot.phoneSilentMs, slot.hostSilentMs) >= thresholdMs
}

const sameDevice = (a: CredentialReservation, b: CredentialReservation) =>
  a.userId === b.userId && a.relayDeviceId === b.relayDeviceId

// The dialing device's own silent splices, most silent phone first. Only a resume credential
// proves a device; an invite is a bearer link, so it never takes a slot.
export function reclaimable(
  dialer: CredentialReservation,
  conns: Record<string, Conn>,
  slots: Map<string, SlotDetail>,
  thresholdMs: number
): string[] {
  if (dialer.credentialKind !== 'resume') {
    return []
  }
  return Object.keys(conns)
    .filter(
      (id) =>
        conns[id].phase === 'active' &&
        sameDevice(conns[id].reservation, dialer) &&
        bothSilent(slots.get(id), thresholdMs)
    )
    .sort((a, b) => slots.get(b)!.phoneSilentMs! - slots.get(a)!.phoneSilentMs!)
}

const PHONE_SILENT_BUCKETS_MS = [60_000, 300_000, 1_800_000, Infinity]

// slots_full's doubles (metrics.ts documents the order). Counts and ages only, never an identifier.
export function slotCensus(
  dialer: CredentialReservation,
  conns: Record<string, Conn>,
  slots: Map<string, SlotDetail>,
  thresholdMs: number
): { devices: number; extra: number[] } {
  const ids = Object.keys(conns)
  const mine = ids.filter((id) => sameDevice(conns[id].reservation, dialer))
  const silent = (list: string[]) =>
    list.filter((id) => bothSilent(slots.get(id), thresholdMs)).length
  const buckets = PHONE_SILENT_BUCKETS_MS.map(() => 0)
  let unknown = 0
  let oldestMs = -1
  for (const id of ids) {
    const slot = slots.get(id)
    oldestMs = Math.max(oldestMs, slot?.ageMs ?? -1)
    const phoneSilent = slot?.phoneSilentMs ?? null
    if (phoneSilent === null) {
      unknown++
    } else {
      buckets[PHONE_SILENT_BUCKETS_MS.findIndex((limit) => phoneSilent < limit)]++
    }
  }
  return {
    devices: new Set(
      ids.map((id) =>
        JSON.stringify([conns[id].reservation.userId, conns[id].reservation.relayDeviceId])
      )
    ).size,
    extra: [
      mine.length,
      oldestMs < 0 ? -1 : Math.round(oldestMs / 1000),
      ...buckets,
      unknown,
      silent(ids),
      silent(mine),
      ids.filter((id) => conns[id].phase === 'pending').length
    ]
  }
}
