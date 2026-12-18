import { RELAY_REVOKE_OUTBOX_FILENAME } from '../../rpc/server/pairing/mobile-pairing-files'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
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
    if (!existsSync(this.path)) {
      return []
    }
    try {
      return this.read().filter(
        (item): item is RelayRevokeOutboxItem =>
          isItem(item) &&
          item.ownerIdentityKey === ownerIdentityKey &&
          item.relayHostId === relayHostId
      )
    } catch {
      return []
    }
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
    writeSecureJsonFile(this.path, items)
  }

  // Preserve unknown rows on mutation and refuse to replace an unreadable outbox.
  private read(): unknown[] {
    try {
      hardenExistingSecureFile(this.path)
      const parsed: unknown = JSON.parse(readFileSync(this.path, 'utf-8'))
      if (Array.isArray(parsed)) {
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
