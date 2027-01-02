const HEADER_BYTES = 12
const STAT_BYTES = 40
const DEVICE_OFFSET = 16
const EXTENDED_FLAG = 0x4000

/** The st_dev values (low 32 bits, 0 when unset) in a Git index; null for a split, cut-off or unknown one. */
export function readGitIndexDevices(index: Buffer, hashBytes: 20 | 32): Set<number> | null {
  const end = index.length - hashBytes
  if (end < HEADER_BYTES || index.toString('latin1', 0, 4) !== 'DIRC') {
    return null
  }
  const version = index.readUInt32BE(4)
  if (version < 2 || version > 4) {
    return null
  }
  const devices = new Set<number>()
  let entry = HEADER_BYTES
  for (let left = index.readUInt32BE(8); left > 0; left -= 1) {
    const flags = entry + STAT_BYTES + hashBytes
    if (flags + 2 > end) {
      return null
    }
    const device = index.readUInt32BE(entry + DEVICE_OFFSET)
    if (device !== 0) {
      devices.add(device)
    }
    let name = flags + (index.readUInt16BE(flags) & EXTENDED_FLAG ? 4 : 2)
    if (version === 4) {
      // A varint says how much of the previous name to drop.
      while (name < end && index[name] & 0x80) {
        name += 1
      }
      name += 1
    }
    const nameEnd = index.indexOf(0, name)
    if (nameEnd === -1 || nameEnd >= end) {
      return null
    }
    // Before version 4, NULs pad each entry to a multiple of 8 bytes.
    entry = version === 4 ? nameEnd + 1 : entry + (Math.floor((nameEnd - entry) / 8) + 1) * 8
  }
  // A split index keeps its other entries in a shared file.
  return entry > end || index.toString('latin1', entry, entry + 4) === 'link' ? null : devices
}
