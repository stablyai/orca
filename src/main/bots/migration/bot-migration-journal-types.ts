// Shared journal entry types, token helpers, and incremental staging hydration for bot migration.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import type { BotMigrationManifest } from '../../../shared/bots/bot-migration'
import type { BotMoveDestinationReceipt } from '../../../shared/rpc-contract/bots-move-params'

export type SourceMoveJournalEntry = {
  moveId: string
  phase: 'paused-moving' | 'snapshot-ready' | 'moved' | 'uncertain' | 'aborted'
  sourceBotId: string
  sourceWasPaused: boolean
  previousMove?: Bot['move']
  sourceInstallationId: string
  destinationInstallationId: string
  destinationComputerName: string
  destinationBotId?: string
  manifestDigest?: string
  snapshotDir: string
  chunkIndex: Record<string, { file: string; sha256: string; bytes: number }>
  committedAt?: number
  retiredAt?: number
  error?: string
  startedAt: number
  updatedAt: number
}

export type DestinationMoveJournalEntry = {
  moveId: string
  transferTokenHash: string
  transferTokenPlainForOwner?: string
  expiresAt: number
  phase: 'staged' | 'confirming' | 'completed' | 'aborted' | 'uncertain'
  sourceBotId: string
  sourceInstallationId: string
  sourceComputerName: string
  sourceAccountUserId: string | null
  destinationBotId: string
  destinationBotName: string
  destinationInstallationId: string
  manifestDigest: string
  manifest: BotMigrationManifest
  stagingDir: string
  receivedChunks: Record<string, { file: string; sha256: string; bytes: number }>
  receipt?: BotMoveDestinationReceipt
  committedAt?: number
  completedAt?: number
  error?: string
  startedAt: number
  updatedAt: number
}

export type PersistedMigrationJournalFile = {
  version: 1
  source: Record<string, SourceMoveJournalEntry>
  destination: Record<string, DestinationMoveJournalEntry>
}

export function hashTransferToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function verifyTransferToken(expectedHash: string, providedToken: string): boolean {
  if (!providedToken) {
    return false
  }
  const actualHash = hashTransferToken(providedToken)
  const expectedBuf = Buffer.from(expectedHash, 'hex')
  const actualBuf = Buffer.from(actualHash, 'hex')
  return expectedBuf.length === actualBuf.length && timingSafeEqual(expectedBuf, actualBuf)
}

export function mintTransferToken(): string {
  return randomBytes(32).toString('hex')
}

export async function hydrateStagedDestinationChunks(
  loadedData: PersistedMigrationJournalFile
): Promise<void> {
  for (const entry of Object.values(loadedData.destination)) {
    if (entry.phase !== 'staged' || !entry.stagingDir) {
      continue
    }
    const chunksRaw = await readFile(join(entry.stagingDir, 'chunks.ndjson'), 'utf8').catch(
      () => null
    )
    if (!chunksRaw) {
      continue
    }
    const merged = { ...entry.receivedChunks }
    for (const line of chunksRaw.split('\n')) {
      if (!line.trim()) {
        continue
      }
      try {
        const rec: unknown = JSON.parse(line)
        if (
          typeof rec === 'object' &&
          rec !== null &&
          'chunkId' in rec &&
          'file' in rec &&
          'sha256' in rec &&
          'bytes' in rec &&
          typeof rec.chunkId === 'string' &&
          typeof rec.file === 'string' &&
          typeof rec.sha256 === 'string' &&
          typeof rec.bytes === 'number'
        ) {
          merged[rec.chunkId] = { file: rec.file, sha256: rec.sha256, bytes: rec.bytes }
        }
      } catch {
        // Ignore partial trailing line from crash; verify checks completeness on resume.
      }
    }
    entry.receivedChunks = merged
  }
}
