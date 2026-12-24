import { decodeCanonicalBase64Bytes } from '../src/transport/encryption/base64-byte-codec'

const asciiDecoder = new TextDecoder()

// Stands in for the addon's WebAssembly decoder, which the page's script policy blocks.
// Decodes as bytes arrive, so a large image never blocks a frame in end().
export default class TerminalImageDecoder {
  constructor(_keepSize, maxEncodedBytes) {
    this.maxEncodedBytes = maxEncodedBytes
    this.release()
  }
  init() {
    this.release()
    this.chunks = []
  }
  release() {
    this.chunks = null
    this.tail = ''
    this.encodedBytes = 0
    this.padded = false
    this.data8 = null
  }
  put(codes) {
    let codeBits = 0
    for (let index = 0; index < codes.length; index += 1) {
      codeBits |= codes[index]
    }
    this.encodedBytes += codes.length
    if (!this.chunks || this.encodedBytes > this.maxEncodedBytes || codeBits > 127) {
      return 1
    }
    const encoded = this.tail + asciiDecoder.decode(new Uint8Array(codes))
    const whole = encoded.length - (encoded.length % 4)
    this.tail = encoded.slice(whole)
    return this.decode(encoded.slice(0, whole))
  }
  decode(encoded) {
    if (encoded === '') {
      return 0
    }
    const bytes = this.padded ? null : decodeCanonicalBase64Bytes(encoded)
    if (!bytes) {
      return 1
    }
    this.padded = encoded.endsWith('=')
    this.chunks.push(bytes)
    return 0
  }
  end() {
    if (!this.chunks || this.decode(this.tail && this.tail.padEnd(4, '=')) !== 0) {
      return 1
    }
    this.data8 = new Uint8Array(this.chunks.reduce((total, chunk) => total + chunk.length, 0))
    let offset = 0
    for (const chunk of this.chunks) {
      this.data8.set(chunk, offset)
      offset += chunk.length
    }
    this.chunks = null
    return 0
  }
}
