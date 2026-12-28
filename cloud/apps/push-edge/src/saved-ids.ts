import { createHmac } from 'node:crypto'

// How the IDs of an alert are saved. They name folders and servers, so a plain hash would let anyone
// who reads the storage confirm a guess. With another secret, saved ones match nothing: alerts still
// go out, but one waiting at that moment may be repeated, or not be replaced or dismissed.
export class SavedIds {
  private readonly key: Buffer

  constructor(secret: string) {
    this.key = createHmac('sha256', secret).update('orca-push-edge/saved-ids/v1').digest()
  }

  hash(value: unknown): string {
    return this.mac(['hash', value]).toString('base64url').slice(0, 16)
  }

  // The provider needs the collapse ID itself after a restart, so this one can be undone. Alert IDs are
  // unique, so no two collapse IDs share a mask.
  mask(collapseId: string, alertId: string): string {
    return this.flip(Buffer.from(collapseId, 'hex'), alertId).toString('base64url')
  }

  unmask(masked: string, alertId: string): string {
    return this.flip(Buffer.from(masked, 'base64url'), alertId).toString('hex')
  }

  private flip(bytes: Buffer, alertId: string): Buffer {
    const mask = this.mac(['mask', alertId])
    return Buffer.from(bytes.map((byte, index) => byte ^ mask[index]!))
  }

  private mac(value: unknown): Buffer {
    return createHmac('sha256', this.key).update(JSON.stringify(value)).digest()
  }
}
