import { createDecipheriv } from 'node:crypto'

/** WeCom pads media files with PKCS#7 to a 32-byte block (not AES's 16), so unpad manually. */
export function decryptWeComFile(encrypted: Buffer, aesKeyBase64: string): Buffer {
  const key = Buffer.from(aesKeyBase64, 'base64')
  if (key.length !== 32) {
    throw new Error(`Invalid WeCom AES key length: expected 32 bytes, got ${key.length}`)
  }
  if (encrypted.length === 0 || encrypted.length % 16 !== 0) {
    throw new Error('Invalid WeCom encrypted payload length')
  }

  const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
  decipher.setAutoPadding(false)
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()])

  const padLen = decrypted.at(-1)
  if (padLen === undefined || padLen < 1 || padLen > 32 || padLen > decrypted.length) {
    throw new Error('Invalid WeCom PKCS#7 padding')
  }
  for (let i = decrypted.length - padLen; i < decrypted.length; i += 1) {
    if (decrypted[i] !== padLen) {
      throw new Error('Invalid WeCom PKCS#7 padding')
    }
  }
  return decrypted.subarray(0, decrypted.length - padLen)
}
