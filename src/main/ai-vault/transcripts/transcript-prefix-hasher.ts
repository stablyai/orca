import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'

/** The slice of node:crypto's Hash the transcript reader uses; both implementations satisfy it. */
export type PrefixHasher = {
  update(data: Uint8Array): PrefixHasher
  copy(): PrefixHasher
  digest(encoding: 'hex'): string
}

export type ResumableSha256State = { h: number[]; length: number; tail: string }

// prettier-ignore
const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])
const INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]
const W = new Int32Array(64)

/**
 * SHA-256 whose mid-stream state can be saved (#60825). Native Hash objects cannot be persisted,
 * so a restarted scanner could not continue the prefix digest search cursors prove against.
 */
export class ResumableSha256 implements PrefixHasher {
  private readonly h: Int32Array
  private readonly block = new Uint8Array(64)
  private blockLength = 0
  private length = 0

  constructor(state?: { h: ArrayLike<number>; length: number; tail: Uint8Array }) {
    this.h = Int32Array.from(state?.h ?? INITIAL)
    if (state) {
      this.block.set(state.tail)
      this.blockLength = state.tail.length
      this.length = state.length
    }
  }

  static fromState(value: unknown): ResumableSha256 | null {
    if (
      !isRecord(value) ||
      !Array.isArray(value.h) ||
      value.h.length !== 8 ||
      !value.h.every((word) => Number.isInteger(word)) ||
      !Number.isSafeInteger(value.length) ||
      typeof value.tail !== 'string'
    ) {
      return null
    }
    const tail = Buffer.from(value.tail, 'base64')
    const length = Number(value.length)
    return tail.length < 64 && length >= 0 && length % 64 === tail.length
      ? new ResumableSha256({ h: value.h.map(Number), length, tail })
      : null
  }

  exportState(): ResumableSha256State {
    return {
      h: Array.from(this.h),
      length: this.length,
      tail: Buffer.from(this.block.subarray(0, this.blockLength)).toString('base64')
    }
  }

  update(data: Uint8Array): this {
    let offset = 0
    this.length += data.length
    if (this.blockLength > 0) {
      const take = Math.min(64 - this.blockLength, data.length)
      this.block.set(data.subarray(0, take), this.blockLength)
      this.blockLength += take
      offset = take
      if (this.blockLength < 64) {
        return this
      }
      compress(this.h, this.block, 0)
      this.blockLength = 0
    }
    for (; offset + 64 <= data.length; offset += 64) {
      compress(this.h, data, offset)
    }
    this.block.set(data.subarray(offset), 0)
    this.blockLength = data.length - offset
    return this
  }

  copy(): ResumableSha256 {
    return new ResumableSha256({
      h: this.h,
      length: this.length,
      tail: this.block.slice(0, this.blockLength)
    })
  }

  /** Non-destructive, unlike node:crypto: the reader may keep hashing after reporting a digest. */
  digest(_encoding: 'hex'): string {
    const h = Int32Array.from(this.h)
    const padded = new Uint8Array(this.blockLength < 56 ? 64 : 128)
    padded.set(this.block.subarray(0, this.blockLength))
    padded[this.blockLength] = 0x80
    const view = new DataView(padded.buffer)
    view.setUint32(padded.length - 8, Math.floor(this.length / 0x20000000))
    view.setUint32(padded.length - 4, (this.length * 8) >>> 0)
    for (let offset = 0; offset < padded.length; offset += 64) {
      compress(h, padded, offset)
    }
    return Array.from(h, (word) => (word >>> 0).toString(16).padStart(8, '0')).join('')
  }
}

function compress(h: Int32Array, data: Uint8Array, offset: number): void {
  for (let i = 0; i < 16; i++) {
    const o = offset + i * 4
    W[i] = (data[o]! << 24) | (data[o + 1]! << 16) | (data[o + 2]! << 8) | data[o + 3]!
  }
  for (let i = 16; i < 64; i++) {
    const w15 = W[i - 15]!
    const w2 = W[i - 2]!
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3)
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10)
    W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) | 0
  }
  let a = h[0]!
  let b = h[1]!
  let c = h[2]!
  let d = h[3]!
  let e = h[4]!
  let f = h[5]!
  let g = h[6]!
  let hh = h[7]!
  for (let i = 0; i < 64; i++) {
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
    const t1 = (hh + s1 + ((e & f) ^ (~e & g)) + K[i]! + W[i]!) | 0
    const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
    const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0
    hh = g
    g = f
    f = e
    e = (d + t1) | 0
    d = c
    c = b
    b = a
    a = (t1 + t2) | 0
  }
  h[0] = (h[0]! + a) | 0
  h[1] = (h[1]! + b) | 0
  h[2] = (h[2]! + c) | 0
  h[3] = (h[3]! + d) | 0
  h[4] = (h[4]! + e) | 0
  h[5] = (h[5]! + f) | 0
  h[6] = (h[6]! + g) | 0
  h[7] = (h[7]! + hh) | 0
}
