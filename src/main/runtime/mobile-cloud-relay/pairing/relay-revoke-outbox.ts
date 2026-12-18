import { RELAY_REVOKE_OUTBOX_FILENAME } from '../../rpc/server/pairing/mobile-pairing-files'
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  hardenExistingSecureFile,
  writeSecureJsonFile
} from '../../../../shared/secure-storage/secure-file'
import { retryFileWriterLock, withFileWriterLock } from '../../../sqlite/file-writer-lock'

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
  private cached?: { stamp: string; byOwner: Map<string, RelayRevokeOutboxItem[]> }

  constructor(userDataPath: string) {
    this.path = join(userDataPath, RELAY_REVOKE_OUTBOX_FILENAME)
  }

  enqueue(binding: RelayDeviceBinding): RelayRevokeOutboxItem {
    return withFileWriterLock(this.path, () => {
      const items = this.read()
      const existing = items.find(
        (item): item is RelayRevokeOutboxItem =>
          isItem(item) &&
          item.relayHostId === binding.relayHostId &&
          item.relayDeviceId === binding.relayDeviceId &&
          item.ownerIdentityKey === binding.ownerIdentityKey
      )
      if (existing) {
        return existing
      }
      const item = { ...binding, reqId: randomUUID(), createdAt: Date.now() }
      this.save([...items, item])
      return item
    })
  }

  pendingFor(ownerIdentityKey: string, relayHostId: string): readonly RelayRevokeOutboxItem[] {
    try {
      const stamp = this.stamp()
      if (!stamp) {
        this.cached = undefined
        return []
      }
      if (stamp !== this.cached?.stamp) {
        this.read(true)
      }
      const items = this.cached?.byOwner.get(JSON.stringify([ownerIdentityKey, relayHostId]))
      return items?.map((item) => ({ ...item })) ?? []
    } catch {
      this.cached = undefined
      return []
    }
  }

  private stamp(): string | undefined {
    const stat = statSync(this.path, { bigint: true, throwIfNoEntry: false })
    return stat && `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  }

  remove(reqId: string): Promise<void> {
    return retryFileWriterLock(() =>
      withFileWriterLock(this.path, () => {
        const items = this.read()
        const next = items.filter((item) => !isItem(item) || item.reqId !== reqId)
        if (next.length !== items.length) {
          this.save(next)
        }
      })
    )
  }

  private save(items: readonly unknown[]): void {
    this.cached = undefined
    writeSecureJsonFile(this.path, items)
  }

  // Preserve unknown rows on mutation and refuse to replace an unreadable outbox.
  private read(cacheForDemand = false): unknown[] {
    if (cacheForDemand) {
      this.cached = undefined
    }
    try {
      hardenExistingSecureFile(this.path)
      // Stamp after hardening (chmod changes ctime), before reading a possible sibling rename.
      const stamp = cacheForDemand && this.stamp()
      const parsed: unknown = JSON.parse(readFileSync(this.path, 'utf-8'))
      if (Array.isArray(parsed)) {
        if (stamp) {
          this.cached = { stamp, byOwner: indexPending(parsed) }
        }
        return parsed
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return []
      }
    }
    throw new Error(
      `Cannot read the relay revoke outbox at ${this.path}. Refusing to overwrite it.`
    )
  }
}

function indexPending(items: readonly unknown[]): Map<string, RelayRevokeOutboxItem[]> {
  const byOwner = new Map<string, RelayRevokeOutboxItem[]>()
  for (const item of items) {
    if (isItem(item)) {
      const key = JSON.stringify([item.ownerIdentityKey, item.relayHostId])
      const group = byOwner.get(key) ?? []
      group.push(item)
      byOwner.set(key, group)
    }
  }
  return byOwner
}
