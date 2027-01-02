// A host's place in the push edge. A fingerprint is a hash already, so its own bits spread evenly.
export const EDGE_HOST_SLOTS = 65_536

function bits(hostFingerprint: string, from: number): number {
  const text = hostFingerprint
    .slice(from, from + 4)
    .replaceAll('-', '+')
    .replaceAll('_', '/')
  const binary = atob(text)
  return (binary.charCodeAt(0) << 8) | binary.charCodeAt(1)
}

// Chooses the shard, and is carried by receipt ids so another host's shard can find this one.
export function edgeHostSlot(hostFingerprint: string): number {
  return bits(hostFingerprint, 0)
}

// Independent of the slot, so a partial rollout spreads over every shard.
export function edgeRolloutPoint(hostFingerprint: string): number {
  return (bits(hostFingerprint, 4) / EDGE_HOST_SLOTS) * 100
}

const RECEIPT_PATTERN = /^([0-9a-f]{4})[0-9a-f]{4}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-/

// A UUIDv8: the slot, then random bits. The gateway's own receipts are UUIDv4.
export function mintEdgeReceiptId(hostFingerprint: string): string {
  const random = crypto.randomUUID()
  const slot = edgeHostSlot(hostFingerprint).toString(16).padStart(4, '0')
  return `${slot}${random.slice(4, 14)}8${random.slice(15)}`
}

export function edgeReceiptSlot(receiptId: string): number | null {
  const slot = RECEIPT_PATTERN.exec(receiptId.toLowerCase())?.[1]
  return slot === undefined ? null : Number.parseInt(slot, 16)
}
