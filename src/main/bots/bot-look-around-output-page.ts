// Leave room for a continuation notice below a 4 KiB tool-output threshold.
const PAGE_BYTES = 3 * 1024

export function lookAroundOutputPage(
  output: Buffer,
  offset: number
): { text: string; nextOffset?: number } | null {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > output.length ||
    (offset === output.length && offset !== 0) ||
    (output[offset] & 0xc0) === 0x80
  ) {
    return null
  }

  let end = Math.min(offset + PAGE_BYTES, output.length)
  while (end < output.length && (output[end] & 0xc0) === 0x80) {
    end--
  }
  return {
    text: output.toString('utf8', offset, end),
    ...(end < output.length ? { nextOffset: end } : {})
  }
}
