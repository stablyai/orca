import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  hardenExistingSecureFile,
  isUnreadableError,
  writeSecureJsonFile
} from '#shared/secure-storage/secure-file'
import { sameRelayAccount } from '../authentication/relay-auth-identity'

export type RelayDeviceBinding = {
  relayHostId: string
  relayDeviceId: string
  ownerIdentityKey: string
  inviteExpiresAt?: number
}

export type RelayRevokeOutboxItem = RelayDeviceBinding & {
  reqId: string
  createdAt: number
}

const OUTBOX_FILENAME = 'mobile-relay-revoke-outbox.json'

function isItem(value: unknown): value is RelayRevokeOutboxItem {
  if (!value || typeof value !== 'object') {
    return false
  }
  const item = value as Partial<RelayRevokeOutboxItem>
  return (
    typeof item.reqId === 'string' &&
    typeof item.relayHostId === 'string' &&
    typeof item.relayDeviceId === 'string' &&
    typeof item.ownerIdentityKey === 'string' &&
    (item.inviteExpiresAt === undefined ||
      (typeof item.inviteExpiresAt === 'number' && Number.isFinite(item.inviteExpiresAt))) &&
    typeof item.createdAt === 'number' &&
    Number.isFinite(item.createdAt)
  )
}

export class RelayRevokeOutbox {
  private readonly path: string
  private items: RelayRevokeOutboxItem[]
  /** Unreadable disk state must never be treated as an empty outbox. */
  private outboxUnreadable = false
  /** Sent only under the very team they were queued under: their device may still be paired here. */
  private readonly held = new Set<string>()

  constructor(userDataPath: string) {
    this.path = join(userDataPath, OUTBOX_FILENAME)
    this.items = this.load()
  }

  enqueue(binding: RelayDeviceBinding): RelayRevokeOutboxItem {
    const existing = this.items.find(
      (item) =>
        item.relayHostId === binding.relayHostId &&
        item.relayDeviceId === binding.relayDeviceId &&
        item.ownerIdentityKey === binding.ownerIdentityKey
    )
    if (existing) {
      return existing
    }
    const item = { ...binding, reqId: randomUUID(), createdAt: Date.now() }
    const next = [...this.items, item]
    this.save(next)
    this.items = next
    return item
  }

  pendingFor(ownerIdentityKey: string, relayHostId: string): readonly RelayRevokeOutboxItem[] {
    return this.items.filter(
      (item) =>
        item.relayHostId === relayHostId &&
        (item.ownerIdentityKey === ownerIdentityKey ||
          (sameRelayAccount(item.ownerIdentityKey, ownerIdentityKey) && !this.held.has(item.reqId)))
    )
  }

  /** Older builds queued a device's removal when it renewed its access under another team. Relay removes
   *  by device, so sending one would cut off a device that is still paired here. */
  dropLeftovers(
    /** Null once no device here has the id; `unsure` while the lists can't be read whole. */
    find: (deviceId: string) => { relayBinding?: RelayDeviceBinding } | null | 'unsure'
  ): void {
    const kept = this.items.filter((item) => {
      const device = find(item.relayDeviceId)
      if (device === 'unsure') {
        this.held.add(item.reqId)
        return true
      }
      const now = device?.relayBinding
      return (
        now?.relayHostId !== item.relayHostId ||
        now.ownerIdentityKey === item.ownerIdentityKey ||
        !sameRelayAccount(now.ownerIdentityKey, item.ownerIdentityKey)
      )
    })
    if (kept.length === this.items.length) {
      return
    }
    this.items = kept
    try {
      this.save(kept)
    } catch (error) {
      // Dropped again on the next start; Relay must come up without the disk.
      console.warn('[relay] could not save the revoke outbox:', error)
    }
  }

  remove(reqId: string): void {
    const next = this.items.filter((item) => item.reqId !== reqId)
    if (next.length === this.items.length) {
      return
    }
    this.save(next)
    this.items = next
  }

  private load(): RelayRevokeOutboxItem[] {
    if (!existsSync(this.path)) {
      return []
    }
    try {
      hardenExistingSecureFile(this.path)
      const parsed: unknown = JSON.parse(readFileSync(this.path, 'utf-8'))
      return Array.isArray(parsed) ? parsed.filter(isItem) : []
    } catch (error) {
      // Saving [] over an unreadable outbox loses pending revocations and leaves revoked devices live.
      this.outboxUnreadable = isUnreadableError(error)
      return []
    }
  }

  private save(items: readonly RelayRevokeOutboxItem[]): void {
    if (this.outboxUnreadable) {
      throw new Error(
        `Cannot read the relay revoke outbox at ${this.path}: the read failed. Refusing to overwrite it, which would drop pending revocations.`
      )
    }
    writeSecureJsonFile(this.path, items)
  }
}
