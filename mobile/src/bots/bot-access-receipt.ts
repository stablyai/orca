import { BoundedMap } from '../../../src/shared/collections/bounded-map'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'

// An interrupted open can resume on the answering runtime. Never keep the token.
type Receipt = { botId: string; runtime: string; expires: number }
const pending = new BoundedMap<string, Receipt>({ maxEntries: 8 })

export function botAccessReceipt(token: string) {
  const digest = bytesToHex(sha256(token))
  const held = pending.peek(digest)
  return {
    pending: held && held.expires > Date.now() ? held : undefined,
    save(runtime: string, botId: string) {
      pending.set(digest, { runtime, botId, expires: Date.now() + 300_000 })
    },
    confirm() {
      if (pending.peek(digest) === held) {
        pending.delete(digest)
      }
    }
  }
}
