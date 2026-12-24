import { decodeCanonicalBase64Bytes as decode } from '../src/transport/encryption/base64-byte-codec'
export default class ImageDecoder {
  constructor(_keep, limit) {
    this.limit = limit
  }
  init() {
    this.b64 = ''
  }
  release() {
    this.b64 = null
    this.data8 = null
  }
  put(buf) {
    if (this.b64 == null || buf.length + this.b64.length > this.limit || buf.some((c) => c > 127)) {
      return 1
    }
    this.b64 += new TextDecoder().decode(new Uint8Array(buf))
    return 0
  }
  end() {
    this.data8 = this.b64 && decode(this.b64.padEnd(Math.ceil(this.b64.length / 4) * 4, '='))
    return this.data8 ? 0 : 1
  }
}
