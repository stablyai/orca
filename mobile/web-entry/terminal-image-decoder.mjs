import { decodeCanonicalBase64Bytes } from '../src/transport/encryption/base64-byte-codec'
// The WebView disallows WASM. xterm supplies Base64 in UTF-32 chunks.
export default class ImageDecoder {
  constructor(_keep, limit) {
    this.limit = limit
  }
  init() {
    this.encoded = ''
    this.data8 = null
  }
  release = this.init
  put(chunk) {
    if (this.encoded.length + chunk.length > this.limit || chunk.some((c) => c > 127)) {
      return 1
    }
    this.encoded += new TextDecoder().decode(new Uint8Array(chunk))
    return 0
  }
  end() {
    const padded = this.encoded.padEnd(Math.ceil(this.encoded.length / 4) * 4, '=')
    this.data8 = decodeCanonicalBase64Bytes(padded)
    return this.data8 ? 0 : 1
  }
}
