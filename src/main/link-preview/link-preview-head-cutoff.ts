const HEAD_END = /<\/head[\t\n\f\r />]/i

// A delimiter is only a hint. The parser worker confirms the head closed before we stop reading.
export function createHeadCutoff(
  maxBytes: number
): (chunk: Buffer, size: number) => boolean | 'deferred' {
  let tail = ''
  let pending = false
  // Bound rescans when a stream keeps sending closing tags inside comments or scripts.
  let bytesLeft = 4 * maxBytes
  let attempts = 32
  return (chunk, size) => {
    const text = tail + chunk.toString('latin1')
    tail = text.slice(-6)
    const end = text.lastIndexOf('>')
    if (end === -1) {
      pending ||= HEAD_END.test(text)
      return false
    }
    // A chunk can close one tag and start a second end tag that continues in the next chunk.
    const complete = pending || HEAD_END.test(text.slice(0, end + 1))
    pending = HEAD_END.test(text.slice(end + 1))
    if (!complete) {
      return false
    }
    if (!attempts || size > bytesLeft) {
      return 'deferred'
    }
    bytesLeft -= size
    attempts--
    return true
  }
}
