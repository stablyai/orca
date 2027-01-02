// Leading NUL keeps sealed files distinguishable from legacy plaintext credentials.
export const ORCAD_SEAL_HEADER = Buffer.from([0x00, 0x4f, 0x48, 0x01])

/**
 * By the header that safeStorage or a headless host writes: damaged plaintext can look binary.
 * Text after `v10` is not sealed: no byte of it is binary, or it starts as JSON does.
 */
export function hasSealHeader(raw: Buffer): boolean {
  return (
    /^v\d\d(?!\s*\{\s*"|(?:[^\p{Cc}\uFFFD]|[\t\n\r])*$)/u.test(raw.toString()) ||
    raw.subarray(0, ORCAD_SEAL_HEADER.length).equals(ORCAD_SEAL_HEADER)
  )
}
