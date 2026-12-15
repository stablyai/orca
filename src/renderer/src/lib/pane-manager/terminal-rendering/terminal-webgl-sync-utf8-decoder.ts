const UNICODE_BOM = 0xfeff

/** Matches xterm's Utf8ToUtf32 decoder: carries incomplete multi-byte tails in `interim` and discards invalid/overlong/surrogate bytes. */
export function decodeXtermUtf8Bytes(bytes: Uint8Array, interim: number[]): string {
  const out: string[] = []
  let idx = 0
  const len = bytes.length
  const expectedLen = (lead: number): number =>
    (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 0
  const emitSeq = (seq: number[]): void => {
    const minCp = seq.length === 2 ? 0x80 : seq.length === 3 ? 0x800 : 0x10000
    let cp = seq[0] & (seq.length === 2 ? 0x1f : seq.length === 3 ? 0x0f : 0x07)
    for (let k = 1; k < seq.length; k++) {
      cp = (cp << 6) | (seq[k] & 0x3f)
    }
    if (cp >= minCp && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) && cp !== UNICODE_BOM) {
      out.push(String.fromCodePoint(cp))
    }
  }
  const finishSeq = (seq: number[], needed: number): boolean => {
    while (seq.length < needed && idx < len) {
      if ((bytes[idx] & 0xc0) !== 0x80) {
        return false
      }
      seq.push(bytes[idx++])
    }
    return true
  }

  if (interim.length > 0) {
    const needed = expectedLen(interim[0])
    if (needed === 0 || !finishSeq(interim, needed)) {
      interim.length = 0
    } else if (interim.length === needed) {
      emitSeq(interim)
      interim.length = 0
    } else {
      return ''
    }
  }
  while (idx < len) {
    const b = bytes[idx++]
    if (b < 0x80) {
      out.push(String.fromCharCode(b))
      continue
    }
    const needed = expectedLen(b)
    if (needed === 0) {
      continue
    }
    const seq = [b]
    if (!finishSeq(seq, needed)) {
      continue
    }
    if (seq.length < needed) {
      interim.push(...seq)
      break
    }
    emitSeq(seq)
  }
  return out.join('')
}
