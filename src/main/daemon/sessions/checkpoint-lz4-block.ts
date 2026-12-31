// Minimal RFC-compatible LZ4 block codec for sub-millisecond in-memory checkpoint compression.

const HASH_BITS = 12
const HASH_SIZE = 1 << HASH_BITS
const HASH_MASK = HASH_SIZE - 1
const MIN_MATCH = 4
const MAX_OFFSET = 65_535
const LAST_LITERALS = 5
const MF_LIMIT = 12

function writeLengthExtension(out: Uint8Array, op: number, extra: number): number {
  let rem = extra
  while (rem >= 255) {
    out[op] = 255
    op += 1
    rem -= 255
  }
  out[op] = rem
  return op + 1
}

// Tiny literals are common between runs of terminal output. Avoid allocating a view per run.
function copyLiterals(
  src: Uint8Array,
  start: number,
  out: Uint8Array,
  dest: number,
  length: number
): void {
  if (length > 8) {
    out.set(src.subarray(start, start + length), dest)
    return
  }
  for (let i = 0; i < length; i += 1) {
    out[dest + i] = src[start + i]
  }
}

export function lz4CompressBlock(src: Uint8Array): Uint8Array {
  const n = src.length
  if (n === 0) {
    return new Uint8Array(0)
  }
  // Exact LZ4_COMPRESSBOUND(n) = n + floor(n / 255) + 16 so incompressible inputs can never overflow.
  const out = new Uint8Array(n + Math.floor(n / 255) + 16)
  const hash = new Int32Array(HASH_SIZE).fill(-1)
  let ip = 0
  let anchor = 0
  let op = 0
  const limit = n - MF_LIMIT

  while (ip < limit) {
    const seq = src[ip] | (src[ip + 1] << 8) | (src[ip + 2] << 16) | (src[ip + 3] << 24)
    const h = (Math.imul(seq, 2_654_435_761) >>> (32 - HASH_BITS)) & HASH_MASK
    const ref = hash[h]
    hash[h] = ip
    if (
      ref < 0 ||
      ip - ref > MAX_OFFSET ||
      src[ref] !== src[ip] ||
      src[ref + 1] !== src[ip + 1] ||
      src[ref + 2] !== src[ip + 2] ||
      src[ref + 3] !== src[ip + 3]
    ) {
      ip += 1
      continue
    }

    const litLen = ip - anchor
    const tokenPos = op
    op += 1
    let token = Math.min(15, litLen) << 4
    if (litLen >= 15) {
      op = writeLengthExtension(out, op, litLen - 15)
    }
    copyLiterals(src, anchor, out, op, litLen)
    op += litLen

    const offset = ip - ref
    out[op] = offset & 255
    out[op + 1] = (offset >>> 8) & 255
    op += 2

    let matchLen = MIN_MATCH
    const matchLimit = n - LAST_LITERALS
    while (ip + matchLen < matchLimit && src[ref + matchLen] === src[ip + matchLen]) {
      matchLen += 1
    }
    const encMatch = matchLen - MIN_MATCH
    if (encMatch >= 15) {
      token |= 15
      op = writeLengthExtension(out, op, encMatch - 15)
    } else {
      token |= encMatch
    }
    out[tokenPos] = token

    ip += matchLen
    anchor = ip
  }

  const lastLit = n - anchor
  out[op] = Math.min(15, lastLit) << 4
  op += 1
  if (lastLit >= 15) {
    op = writeLengthExtension(out, op, lastLit - 15)
  }
  out.set(src.subarray(anchor), op)
  op += lastLit
  // Always return a right-sized copy so no oversized scratch buffer is retained.
  return out.slice(0, op)
}

export function lz4DecompressBlock(src: Uint8Array, expectedLength: number): Uint8Array {
  if (!Number.isInteger(expectedLength) || expectedLength < 0) {
    throw new Error('Invalid LZ4 uncompressed length')
  }
  if (expectedLength === 0) {
    if (src.length !== 0) {
      throw new Error('Unexpected LZ4 payload for empty block')
    }
    return new Uint8Array(0)
  }
  const out = new Uint8Array(expectedLength)
  let ip = 0
  let op = 0
  const n = src.length

  while (ip < n) {
    const token = src[ip]
    ip += 1

    let litLen = token >>> 4
    if (litLen === 15) {
      let byte = 255
      while (byte === 255) {
        if (ip >= n) {
          throw new Error('Truncated LZ4 literal length')
        }
        byte = src[ip]
        ip += 1
        litLen += byte
      }
    }
    if (ip + litLen > n || op + litLen > expectedLength) {
      throw new Error('LZ4 literal exceeds bounds')
    }
    copyLiterals(src, ip, out, op, litLen)
    ip += litLen
    op += litLen
    if (ip >= n) {
      break
    }

    if (ip + 2 > n) {
      throw new Error('Truncated LZ4 match offset')
    }
    const offset = src[ip] | (src[ip + 1] << 8)
    ip += 2
    if (offset === 0 || offset > op) {
      throw new Error('Invalid LZ4 match offset')
    }

    let matchLen = (token & 15) + MIN_MATCH
    if ((token & 15) === 15) {
      let byte = 255
      while (byte === 255) {
        if (ip >= n) {
          throw new Error('Truncated LZ4 match length')
        }
        byte = src[ip]
        ip += 1
        matchLen += byte
      }
    }
    if (op + matchLen > expectedLength) {
      throw new Error('LZ4 match exceeds output bounds')
    }
    let ref = op - offset
    if (offset >= matchLen) {
      out.copyWithin(op, ref, ref + matchLen)
      op += matchLen
    } else {
      for (let i = 0; i < matchLen; i += 1) {
        out[op] = out[ref]
        op += 1
        ref += 1
      }
    }
  }

  if (op !== expectedLength) {
    throw new Error(`LZ4 decoded length mismatch: expected ${expectedLength}, got ${op}`)
  }
  return out
}
