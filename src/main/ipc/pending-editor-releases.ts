import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { getSecretStore } from '#shared/secure-storage/secret-store'
import { writeFileDurable } from '../filesystem/durable-file-write'

const receipt = lazyZodSchema(() =>
  z.strictObject({
    environment: z.string().min(1),
    pairingRevision: z.number().int(),
    worktreeId: z.string().min(1),
    instance: z.string().min(1),
    proof: z.string().regex(/^[a-f0-9]{64}$/),
    grant: z.string().uuid(),
    windowKey: z.string().min(1)
  })
)
const snapshot = lazyZodSchema(() =>
  z.strictObject({
    version: z.literal(1),
    entries: z.record(z.string().uuid(), receipt)
  })
)
export type PendingEditorRelease = z.infer<typeof receipt>

// Only after a window has relinquished its write permission. Recovery never reopens an editor.
export class PendingEditorReleases {
  private readonly path: string
  private readonly entries = new Map<string, PendingEditorRelease>()
  private readonly loaded: Promise<void>
  private tail = Promise.resolve()
  constructor(directory: string) {
    this.path = join(directory, 'pending-editor-releases.v1')
    this.loaded = this.load()
  }
  private async load(): Promise<void> {
    let bytes: Buffer
    try {
      bytes = await readFile(this.path)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return
      }
      throw error
    }
    const store = getSecretStore()
    const text = store.decryptStringAsync
      ? await store.decryptStringAsync(bytes, 'electron-sync')
      : store.decryptString(bytes)
    for (const [ticket, entry] of Object.entries(snapshot.parse(JSON.parse(text)).entries)) {
      this.entries.set(ticket, entry)
    }
  }

  async restore(): Promise<Map<string, PendingEditorRelease>> {
    await this.loaded
    return new Map(this.entries)
  }

  put(ticket: string, entry?: PendingEditorRelease): Promise<void> {
    const publish = this.tail.then(async () => {
      await this.loaded
      const next = new Map(this.entries)
      if (entry) {
        next.set(ticket, receipt.parse(entry))
      } else {
        next.delete(ticket)
      }
      const store = getSecretStore()
      if (!store.isEncryptionAvailable('electron-sync') || store.describeProtectionGap()) {
        throw new Error('Cannot securely persist an editor release.')
      }
      const text = JSON.stringify({ version: 1, entries: Object.fromEntries(next) })
      const payload = store.encryptStringAsync
        ? await store.encryptStringAsync(text, 'electron-sync')
        : store.encryptString(text)
      await writeFileDurable(`${this.path}.${randomUUID()}`, this.path, payload, 0o600)
      if (entry) {
        this.entries.set(ticket, entry)
      } else {
        this.entries.delete(ticket)
      }
    })
    this.tail = publish.then(
      () => undefined,
      () => undefined
    )
    return publish
  }
}
