import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'

const NONCE_BYTES = 12
const TAG_BYTES = 16
// Shared by everything in this process that has no secret to use, such as a local server.
const processSecret = randomBytes(32)

// The collapse ID stands for an alert's ID, which names folders, hosts and automations. It is a plain
// hash, and the providers need it unchanged to replace an alert, so the database only gets it under
// this key: encrypted where an instance has to read it back, as an HMAC where it is looked up.
export class AlertIdKey {
  private readonly encryption: Buffer
  private readonly lookup: Buffer

  // Every instance needs the same secret, and the database must not hold it.
  constructor(secret: string | Buffer = processSecret) {
    const keys = Buffer.from(hkdfSync('sha256', secret, '', 'orca-push/alert-id/v1', 64))
    this.encryption = keys.subarray(0, 32)
    this.lookup = keys.subarray(32)
  }

  seal(collapseId: string): string {
    const nonce = randomBytes(NONCE_BYTES)
    const cipher = createCipheriv('aes-256-gcm', this.encryption, nonce)
    const text = Buffer.concat([cipher.update(collapseId, 'hex'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), text]).toString('base64')
  }

  // Undefined when it was sealed under another secret, as while that is being replaced.
  open(sealed: string): string | undefined {
    const bytes = Buffer.from(sealed, 'base64')
    try {
      const nonce = bytes.subarray(0, NONCE_BYTES)
      const decipher = createDecipheriv('aes-256-gcm', this.encryption, nonce, {
        authTagLength: TAG_BYTES
      })
      decipher.setAuthTag(bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES))
      const text = decipher.update(bytes.subarray(NONCE_BYTES + TAG_BYTES))
      return Buffer.concat([text, decipher.final()]).toString('hex')
    } catch {
      return undefined
    }
  }

  lookupId(collapseId: string): string {
    return createHmac('sha256', this.lookup).update(collapseId).digest('hex')
  }
}
