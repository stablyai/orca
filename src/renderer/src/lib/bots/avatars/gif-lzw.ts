// GIF sub-block framing and LZW bitstream decoder.

export function skipGifSubBlocks(bytes: Uint8Array, start: number): number {
  let offset = start
  while (offset < bytes.byteLength) {
    const size = bytes[offset++]!
    if (size === 0) {
      return offset
    }
    offset += size
    if (offset > bytes.byteLength) {
      throw new Error('bot_avatar_invalid')
    }
  }
  throw new Error('bot_avatar_invalid')
}

export function collectGifSubBlocks(
  bytes: Uint8Array,
  start: number
): { data: Uint8Array; next: number } {
  let offset = start
  let total = 0
  while (offset < bytes.byteLength) {
    const size = bytes[offset++]!
    if (size === 0) {
      const data = new Uint8Array(total)
      let read = start
      let write = 0
      while (true) {
        const blockSize = bytes[read++]!
        if (blockSize === 0) {
          break
        }
        data.set(bytes.subarray(read, read + blockSize), write)
        read += blockSize
        write += blockSize
      }
      return { data, next: offset }
    }
    total += size
    offset += size
    if (offset > bytes.byteLength) {
      throw new Error('bot_avatar_invalid')
    }
  }
  throw new Error('bot_avatar_invalid')
}

export function decodeGifLzw(
  data: Uint8Array,
  minCodeSize: number,
  pixelCount: number
): Uint8Array {
  if (minCodeSize < 2 || minCodeSize > 11) {
    throw new Error('bot_avatar_invalid')
  }
  const clearCode = 1 << minCodeSize
  const eoiCode = clearCode + 1
  const prefix = new Int16Array(4096)
  const suffix = new Uint8Array(4096)
  const stack = new Uint8Array(4096)
  const output = new Uint8Array(pixelCount)

  let codeSize = minCodeSize + 1
  let codeMask = (1 << codeSize) - 1
  let nextCode = eoiCode + 1
  let prevCode = -1
  let firstChar = 0

  let bitBuffer = 0
  let bitCount = 0
  let bytePos = 0
  let outPos = 0

  const readCode = (): number => {
    while (bitCount < codeSize) {
      if (bytePos >= data.byteLength) {
        throw new Error('bot_avatar_invalid')
      }
      bitBuffer |= data[bytePos++]! << bitCount
      bitCount += 8
    }
    const code = bitBuffer & codeMask
    bitBuffer >>>= codeSize
    bitCount -= codeSize
    return code
  }

  while (outPos < pixelCount) {
    const code = readCode()
    if (code === clearCode) {
      codeSize = minCodeSize + 1
      codeMask = (1 << codeSize) - 1
      nextCode = eoiCode + 1
      prevCode = -1
      continue
    }
    if (code === eoiCode) {
      break
    }
    if (prevCode === -1) {
      if (code >= clearCode) {
        throw new Error('bot_avatar_invalid')
      }
      output[outPos++] = code
      prevCode = code
      firstChar = code
      continue
    }

    let cur = code
    let stackTop = 0
    if (cur >= nextCode) {
      if (cur > nextCode) {
        throw new Error('bot_avatar_invalid')
      }
      stack[stackTop++] = firstChar
      cur = prevCode
    }
    while (cur >= clearCode) {
      if (stackTop >= 4096) {
        throw new Error('bot_avatar_invalid')
      }
      stack[stackTop++] = suffix[cur]!
      cur = prefix[cur]!
    }
    firstChar = cur
    stack[stackTop++] = firstChar

    while (stackTop > 0 && outPos < pixelCount) {
      output[outPos++] = stack[--stackTop]!
    }

    if (nextCode < 4096) {
      prefix[nextCode] = prevCode
      suffix[nextCode] = firstChar
      nextCode += 1
      if (nextCode > codeMask && codeSize < 12) {
        codeSize += 1
        codeMask = (1 << codeSize) - 1
      }
    }
    prevCode = code
  }

  if (outPos < pixelCount) {
    throw new Error('bot_avatar_invalid')
  }
  return output
}
