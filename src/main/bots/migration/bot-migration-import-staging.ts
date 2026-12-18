// Staging, chunk assembly, and integrity verification for destination bot moves.

import { createHash } from 'node:crypto'
import { BOT_MIGRATION_TRANSFER_TTL_MS } from '../../../shared/bots/bot-migration'
import type {
  BotMoveStageParams,
  BotMoveStageResult,
  BotMoveVerifyParams
} from '../../../shared/rpc-contract/bots-move-params'
import { resolveHostMigrationSummary, resolveMigrationJournal } from './bot-migration-host-info'
import { assembleStagedChunks, stageBotMoveChunkDestination } from './bot-migration-import-chunks'
import {
  assertAuthorizedImportToken,
  assertImportManifestIntegrity,
  buildImportChecklistForManifest,
  computeImportCollisions,
  type BotMigrationDestinationRuntime
} from './bot-migration-import-state'
import {
  hashTransferToken,
  mintTransferToken,
  type DestinationMoveJournalEntry
} from './bot-migration-journal-store'

export { assembleStagedChunks, stageBotMoveChunkDestination }

function buildCommittedStageResult(
  runtime: BotMigrationDestinationRuntime,
  entry: DestinationMoveJournalEntry,
  destHost: Awaited<ReturnType<typeof resolveHostMigrationSummary>>,
  transferToken: string,
  expiresAt: number,
  workspaceResolutions: BotMoveStageParams['workspaceResolutions']
): BotMoveStageResult {
  const { checklist, workspaceCandidates } = buildImportChecklistForManifest(
    runtime,
    entry.manifest,
    workspaceResolutions
  )
  return {
    moveId: entry.moveId,
    manifestDigest: entry.manifestDigest,
    transferToken,
    expiresAt,
    destinationBotId: entry.destinationBotId,
    destinationName: entry.destinationBotName,
    destinationHost: destHost,
    collisions: {
      botIdTaken: false,
      botNameTaken: false,
      collidingChatIds: [],
      remappedChatIds: {},
      collidingItemUids: [],
      collidingAutomationIds: []
    },
    checklist,
    workspaceCandidates,
    missingChunks: [],
    state: entry.phase === 'confirming' ? 'confirming' : 'completed'
  }
}

export async function stageBotMoveDestination(
  runtime: BotMigrationDestinationRuntime,
  params: BotMoveStageParams
): Promise<BotMoveStageResult> {
  const journal = resolveMigrationJournal(runtime)
  return journal.serialize(async () => {
    runtime.bots.assertEnabled()
    const destHost = await resolveHostMigrationSummary(runtime)
    const { manifest, manifestDigest } = params
    assertImportManifestIntegrity(manifest, manifestDigest)

    if (manifest.destination.installationId !== destHost.installationId) {
      throw new Error('Destination installation ID does not match this computer.')
    }
    if (manifest.source.installationId === destHost.installationId) {
      throw new Error('Source and destination refer to the same computer.')
    }
    if (
      !manifest.source.accountUserId ||
      !destHost.accountUserId ||
      manifest.source.accountUserId !== destHost.accountUserId
    ) {
      throw new Error(
        'Both computers must be signed into the same Orca account before moving a bot.'
      )
    }

    const existing = await journal.getDestination(manifest.moveId)
    if (existing && existing.phase !== 'aborted') {
      if (existing.manifestDigest !== manifestDigest) {
        throw new Error('This move ID was already staged with a different manifest.')
      }
      const transferToken = mintTransferToken()
      const expiresAt = Date.now() + BOT_MIGRATION_TRANSFER_TTL_MS
      if (existing.phase === 'confirming' || existing.phase === 'completed') {
        await journal.saveDestination({
          ...existing,
          transferTokenHash: hashTransferToken(transferToken),
          expiresAt,
          updatedAt: Date.now()
        })
        return buildCommittedStageResult(
          runtime,
          existing,
          destHost,
          transferToken,
          expiresAt,
          params.workspaceResolutions
        )
      }
      const requestedName = (params.destinationName ?? existing.destinationBotName).trim()
      const { collisions, destinationBotId, destinationName } = await computeImportCollisions(
        runtime,
        manifest,
        requestedName,
        params.allowIdRemap
      )
      const { checklist, workspaceCandidates } = buildImportChecklistForManifest(
        runtime,
        manifest,
        params.workspaceResolutions
      )
      await journal.saveDestination({
        ...existing,
        destinationBotId,
        destinationBotName: destinationName,
        transferTokenHash: hashTransferToken(transferToken),
        expiresAt,
        updatedAt: Date.now()
      })
      const missingChunks = manifest.chunks
        .map((c) => c.chunkId)
        .filter((id) => !existing.receivedChunks[id])
      return {
        moveId: existing.moveId,
        manifestDigest,
        transferToken,
        expiresAt,
        destinationBotId,
        destinationName,
        destinationHost: destHost,
        collisions,
        checklist,
        workspaceCandidates,
        missingChunks,
        state: 'staged'
      }
    }

    const requestedName = (
      params.destinationName ?? String(manifest.sourceBot.name ?? 'Bot')
    ).trim()
    const { collisions, destinationBotId, destinationName } = await computeImportCollisions(
      runtime,
      manifest,
      requestedName,
      params.allowIdRemap
    )
    const { checklist, workspaceCandidates } = buildImportChecklistForManifest(
      runtime,
      manifest,
      params.workspaceResolutions
    )

    const transferToken = mintTransferToken()
    const now = Date.now()
    const expiresAt = now + BOT_MIGRATION_TRANSFER_TTL_MS
    await journal.saveDestination({
      moveId: manifest.moveId,
      transferTokenHash: hashTransferToken(transferToken),
      expiresAt,
      phase: 'staged',
      sourceBotId: String(manifest.sourceBot.id ?? ''),
      sourceInstallationId: manifest.source.installationId,
      sourceComputerName: manifest.source.computerName,
      sourceAccountUserId: manifest.source.accountUserId,
      destinationBotId,
      destinationBotName: destinationName,
      destinationInstallationId: destHost.installationId,
      manifestDigest,
      manifest,
      stagingDir: journal.destinationStagingDir(manifest.moveId),
      receivedChunks: {},
      startedAt: now,
      updatedAt: now
    })

    return {
      moveId: manifest.moveId,
      manifestDigest,
      transferToken,
      expiresAt,
      destinationBotId,
      destinationName,
      destinationHost: destHost,
      collisions,
      checklist,
      workspaceCandidates,
      missingChunks: manifest.chunks.map((c) => c.chunkId),
      state: 'staged'
    }
  })
}

export async function verifyBotMoveDestination(
  runtime: BotMigrationDestinationRuntime,
  params: BotMoveVerifyParams
): Promise<BotMoveStageResult> {
  const journal = resolveMigrationJournal(runtime)
  const entry = await journal.getDestination(params.moveId)
  if (!entry || entry.phase === 'aborted') {
    throw new Error('Destination staged move not found.')
  }
  assertAuthorizedImportToken(entry, params.transferToken)
  if (entry.manifestDigest !== params.manifestDigest) {
    throw new Error('Manifest digest mismatch.')
  }
  const destHost = await resolveHostMigrationSummary(runtime)
  if (entry.phase === 'confirming' || entry.phase === 'completed') {
    return buildCommittedStageResult(
      runtime,
      entry,
      destHost,
      params.transferToken,
      entry.expiresAt,
      params.workspaceResolutions
    )
  }
  const missingChunks = entry.manifest.chunks
    .map((c) => c.chunkId)
    .filter((id) => !entry.receivedChunks[id])
  if (missingChunks.length > 0) {
    throw new Error(`Cannot verify move: ${missingChunks.length} chunk(s) missing.`)
  }
  for (const chunk of entry.manifest.chunks) {
    const stored = entry.receivedChunks[chunk.chunkId]
    const bytes = await journal.readChunkPayload(entry.stagingDir, stored.file)
    const actualSha = createHash('sha256').update(bytes).digest('hex')
    if (actualSha !== chunk.sha256) {
      throw new Error(`Checksum verification failed for staged chunk "${chunk.chunkId}".`)
    }
  }
  const { collisions } = await computeImportCollisions(
    runtime,
    entry.manifest,
    entry.destinationBotName,
    true
  )
  const { checklist, workspaceCandidates } = buildImportChecklistForManifest(
    runtime,
    entry.manifest,
    params.workspaceResolutions
  )
  return {
    moveId: entry.moveId,
    manifestDigest: entry.manifestDigest,
    transferToken: params.transferToken,
    expiresAt: entry.expiresAt,
    destinationBotId: entry.destinationBotId,
    destinationName: entry.destinationBotName,
    destinationHost: destHost,
    collisions,
    checklist,
    workspaceCandidates,
    missingChunks: [],
    state: 'staged'
  }
}
