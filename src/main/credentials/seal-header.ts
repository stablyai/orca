// Leading NUL keeps sealed files distinguishable from legacy plaintext credentials.
export const ORCAD_SEAL_HEADER = Buffer.from([0x00, 0x4f, 0x48, 0x01])

/** By the header that safeStorage or a headless host writes: damaged plaintext can look binary. */
export function hasSealHeader(raw: Buffer): boolean {
  return (
    /^v\d\d/u.test(raw.toString('latin1', 0, 3)) ||
    raw.subarray(0, ORCAD_SEAL_HEADER.length).equals(ORCAD_SEAL_HEADER)
  )
}
