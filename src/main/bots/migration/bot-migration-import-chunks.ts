// Destination staged chunk persistence, duplicate/repair handling, and ordered assembly.
import { createHash } from 'node:crypto'
import type { BotMigrationManifest } from '../../../shared/bots/bot-migration'
import type { BotMoveStageChunkParams } from '../../../shared/rpc-contract/bots-move-params'
import { resolveMigrationJournal } from './bot-migration-host-info'
import {
  assertAuthorizedImportToken,
  type BotMigrationDestinationRuntime
} from './bot-migration-import-state'
import type { DestinationMoveJournalEntry } from './bot-migration-journal-store'

export async function stageBotMoveChunkDestination(
  runtime: BotMigrationDestinationRuntime,
  params: BotMoveStageChunkParams
): Promise<{ received: true; chunkId: string; remaining: number }> {
  const journal = resolveMigrationJournal(runtime)
  return journal.serialize(async () => {
    const entry = await journal.getDestination(params.moveId)
    if (!entry || entry.phase !== 'staged') {
      throw new Error('Destination staging session not found or no longer staged.')
    }
    assertAuthorizedImportToken(entry, params.transferToken)

    const expected = entry.manifest.chunks.find((c) => c.chunkId === params.chunkId)
    if (!expected) {
      throw new Error(`Unexpected chunk "${params.chunkId}".`)
    }
    if (expected.sha256 !== params.sha256) {
      throw new Error(`Chunk "${params.chunkId}" digest mismatch against manifest.`)
    }
    const bytes = Buffer.from(params.dataBase64, 'base64')
    if (bytes.length !== expected.bytes) {
      throw new Error(`Chunk "${params.chunkId}" byte length mismatch.`)
    }
    const actualSha = createHash('sha256').update(bytes).digest('hex')
    if (actualSha !== expected.sha256) {
      throw new Error(`Chunk "${params.chunkId}" payload checksum failed.`)
    }

    const existing = entry.receivedChunks[params.chunkId]
    if (existing && existing.sha256 === actualSha) {
      const diskValid = await journal
        .readChunkPayload(entry.stagingDir, existing.file)
        .then((buf) => createHash('sha256').update(buf).digest('hex') === actualSha)
        .catch(() => false)
      if (diskValid) {
        const remaining = entry.manifest.chunks.filter(
          (c) => !entry.receivedChunks[c.chunkId]
        ).length
        return { received: true, chunkId: params.chunkId, remaining }
      }
    }

    const file = await journal.writeChunkPayload(entry.stagingDir, params.chunkId, bytes)
    const updated = await journal.recordDestinationChunk(entry, params.chunkId, {
      file,
      sha256: actualSha,
      bytes: bytes.length
    })
    const remaining = entry.manifest.chunks.filter((c) => !updated.receivedChunks[c.chunkId]).length
    return { received: true, chunkId: params.chunkId, remaining }
  })
}

export async function assembleStagedChunks(
  runtime: BotMigrationDestinationRuntime,
  entry: DestinationMoveJournalEntry,
  prefixMatch: (chunk: BotMigrationManifest['chunks'][number]) => string | null
): Promise<Map<string, Buffer>> {
  const journal = resolveMigrationJournal(runtime)
  const groups = new Map<string, { part: number; chunkId: string; sha256: string }[]>()
  for (const chunk of entry.manifest.chunks) {
    const key = prefixMatch(chunk)
    if (!key) {
      continue
    }
    const hashIdx = chunk.chunkId.lastIndexOf('#')
    const part = hashIdx !== -1 ? Number(chunk.chunkId.slice(hashIdx + 1)) : 0
    const list = groups.get(key) ?? []
    list.push({ part, chunkId: chunk.chunkId, sha256: chunk.sha256 })
    groups.set(key, list)
  }
  const output = new Map<string, Buffer>()
  for (const [key, parts] of groups) {
    parts.sort((a, b) => a.part - b.part)
    const buffers: Buffer[] = []
    for (const part of parts) {
      const stored = entry.receivedChunks[part.chunkId]
      if (!stored) {
        throw new Error(`Missing staged chunk "${part.chunkId}".`)
      }
      const buf = await journal.readChunkPayload(entry.stagingDir, stored.file)
      const sha = createHash('sha256').update(buf).digest('hex')
      if (sha !== part.sha256) {
        throw new Error(`Staged chunk "${part.chunkId}" checksum corrupted on disk.`)
      }
      buffers.push(buf)
    }
    output.set(key, Buffer.concat(buffers))
  }
  return output
}
