// Durable per-profile migration journal & staging/snapshot storage under <userData>/bot-migrations.
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BotMoveHostJournalView } from '../../../shared/rpc-contract/bots-move-params'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import {
  hydrateStagedDestinationChunks,
  type DestinationMoveJournalEntry,
  type PersistedMigrationJournalFile,
  type SourceMoveJournalEntry
} from './bot-migration-journal-types'

export {
  hashTransferToken,
  mintTransferToken,
  verifyTransferToken,
  type DestinationMoveJournalEntry,
  type SourceMoveJournalEntry
} from './bot-migration-journal-types'

export class BotMigrationJournalStore {
  private readonly rootDir: string
  private readonly journalPath: string
  private data: PersistedMigrationJournalFile | null = null
  private loadPromise: Promise<PersistedMigrationJournalFile> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly userDataPath: () => string) {
    const base = join(this.userDataPath(), 'bot-migrations')
    this.rootDir = base
    this.journalPath = join(base, 'journal.json')
  }

  private ensureLoaded(): Promise<PersistedMigrationJournalFile> {
    if (this.data) {
      return Promise.resolve(this.data)
    }
    this.loadPromise ??= this.readFromDisk().finally(() => {
      this.loadPromise = null
    })
    return this.loadPromise
  }

  private async readFromDisk(): Promise<PersistedMigrationJournalFile> {
    let raw: string
    try {
      raw = await readFile(this.journalPath, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        this.data = { version: 1, source: {}, destination: {} }
        return this.data
      }
      throw new Error(
        `Failed to read migration journal: ${error instanceof Error ? error.message : String(error)}`
      )
    }
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('version' in parsed) ||
      parsed.version !== 1
    ) {
      throw new Error('Migration journal format is unrecognized or corrupt.')
    }
    const source =
      'source' in parsed && typeof parsed.source === 'object' && parsed.source !== null
        ? parsed.source
        : {}
    const destination =
      'destination' in parsed &&
      typeof parsed.destination === 'object' &&
      parsed.destination !== null
        ? parsed.destination
        : {}
    const loadedData: PersistedMigrationJournalFile = {
      version: 1,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated version=1 journal object written by this store.
      source: source as PersistedMigrationJournalFile['source'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated version=1 journal object written by this store.
      destination: destination as PersistedMigrationJournalFile['destination']
    }
    // Hydrate any chunk receipts recorded incrementally to staging before full journal save.
    await hydrateStagedDestinationChunks(loadedData)
    this.data = loadedData
    return loadedData
  }

  private async persistData(nextData: PersistedMigrationJournalFile): Promise<void> {
    await mkdir(this.rootDir, { recursive: true, mode: 0o700 })
    await writeFileDurable(
      durableWriteTempPath(this.journalPath),
      this.journalPath,
      JSON.stringify(nextData),
      0o600
    )
    this.data = nextData
  }

  serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn)
    this.queue = run.catch(() => {})
    return run
  }

  sourceSnapshotDir(moveId: string): string {
    return join(this.rootDir, 'source', moveId)
  }

  destinationStagingDir(moveId: string): string {
    return join(this.rootDir, 'staging', moveId)
  }

  async getSource(moveId: string): Promise<SourceMoveJournalEntry | null> {
    return (await this.ensureLoaded()).source[moveId] ?? null
  }

  async findActiveSourceForBot(botId: string): Promise<SourceMoveJournalEntry | null> {
    const entries = Object.values((await this.ensureLoaded()).source)
      .filter((entry) => entry.sourceBotId === botId && entry.phase !== 'aborted')
      .sort((a, b) => b.updatedAt - a.updatedAt)
    return entries[0] ?? null
  }

  async getDestination(moveId: string): Promise<DestinationMoveJournalEntry | null> {
    return (await this.ensureLoaded()).destination[moveId] ?? null
  }

  async findActiveDestinationForBot(botId: string): Promise<DestinationMoveJournalEntry | null> {
    const entries = Object.values((await this.ensureLoaded()).destination)
      .filter(
        (entry) =>
          (entry.destinationBotId === botId || entry.sourceBotId === botId) &&
          entry.phase !== 'aborted'
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
    return entries[0] ?? null
  }

  async listViews(filter?: { moveId?: string; botId?: string }): Promise<BotMoveHostJournalView[]> {
    const out: BotMoveHostJournalView[] = []
    const file = await this.ensureLoaded()
    for (const s of Object.values(file.source)) {
      if (filter?.moveId && s.moveId !== filter.moveId) {
        continue
      }
      if (filter?.botId && s.sourceBotId !== filter.botId) {
        continue
      }
      out.push({
        role: 'source',
        moveId: s.moveId,
        phase: s.phase,
        sourceBotId: s.sourceBotId,
        destinationBotId: s.destinationBotId ?? null,
        sourceInstallationId: s.sourceInstallationId,
        destinationInstallationId: s.destinationInstallationId,
        peerComputerName: s.destinationComputerName,
        manifestDigest: s.manifestDigest,
        startedAt: s.startedAt,
        updatedAt: s.updatedAt,
        committedAt: s.committedAt,
        retiredAt: s.retiredAt,
        error: s.error
      })
    }
    for (const d of Object.values(file.destination)) {
      if (filter?.moveId && d.moveId !== filter.moveId) {
        continue
      }
      if (filter?.botId && d.destinationBotId !== filter.botId && d.sourceBotId !== filter.botId) {
        continue
      }
      out.push({
        role: 'destination',
        moveId: d.moveId,
        phase: d.phase,
        sourceBotId: d.sourceBotId,
        destinationBotId: d.destinationBotId,
        sourceInstallationId: d.sourceInstallationId,
        destinationInstallationId: d.destinationInstallationId,
        peerComputerName: d.sourceComputerName,
        manifestDigest: d.manifestDigest,
        startedAt: d.startedAt,
        updatedAt: d.updatedAt,
        committedAt: d.committedAt,
        error: d.error
      })
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async saveSource(entry: SourceMoveJournalEntry): Promise<void> {
    const current = await this.ensureLoaded()
    await this.persistData({ ...current, source: { ...current.source, [entry.moveId]: entry } })
  }

  async saveDestination(entry: DestinationMoveJournalEntry): Promise<void> {
    const current = await this.ensureLoaded()
    await this.persistData({
      ...current,
      destination: { ...current.destination, [entry.moveId]: entry }
    })
  }

  async recordDestinationChunk(
    entry: DestinationMoveJournalEntry,
    chunkId: string,
    receipt: { file: string; sha256: string; bytes: number }
  ): Promise<DestinationMoveJournalEntry> {
    await mkdir(entry.stagingDir, { recursive: true, mode: 0o700 })
    await appendFile(
      join(entry.stagingDir, 'chunks.ndjson'),
      `${JSON.stringify({ chunkId, ...receipt })}\n`,
      { encoding: 'utf8', mode: 0o600 }
    )
    const updated: DestinationMoveJournalEntry = {
      ...entry,
      receivedChunks: { ...entry.receivedChunks, [chunkId]: receipt },
      updatedAt: Date.now()
    }
    const current = await this.ensureLoaded()
    current.destination[entry.moveId] = updated
    return updated
  }

  async writeChunkPayload(dir: string, chunkId: string, bytes: Buffer): Promise<string> {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const safeName = `${createHash('sha256').update(chunkId).digest('hex')}.bin`
    const filePath = join(dir, safeName)
    await writeFile(filePath, bytes, { mode: 0o600 })
    return safeName
  }

  async readChunkPayload(dir: string, fileName: string): Promise<Buffer> {
    return readFile(join(dir, fileName))
  }

  async cleanupDir(dir: string): Promise<void> {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
