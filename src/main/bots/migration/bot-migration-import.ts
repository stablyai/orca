// Destination-side bot migration engine: confirm, reclaim token, activate, abort, and re-exports.

import { BOT_MIGRATION_TRANSFER_TTL_MS } from '../../../shared/bots/bot-migration'
import type {
  BotMoveAbortParams,
  BotMoveActivateParams,
  BotMoveConfirmParams,
  BotMoveDestinationReceipt
} from '../../../shared/rpc-contract/bots-move-params'
import { createBotControllerMigration } from './bot-controller-migration'
import { resolveHostMigrationSummary, resolveMigrationJournal } from './bot-migration-host-info'
import { hashTransferToken, mintTransferToken } from './bot-migration-journal-store'
import { applyDestinationBotCommit } from './bot-migration-import-apply'
import {
  assertAuthorizedImportToken,
  buildImportChecklistForManifest,
  computeImportCollisions,
  type BotMigrationDestinationRuntime
} from './bot-migration-import-state'
import {
  stageBotMoveChunkDestination,
  stageBotMoveDestination,
  verifyBotMoveDestination
} from './bot-migration-import-staging'

export {
  stageBotMoveChunkDestination,
  stageBotMoveDestination,
  verifyBotMoveDestination,
  type BotMigrationDestinationRuntime
}

export async function confirmBotMoveDestination(
  runtime: BotMigrationDestinationRuntime,
  params: BotMoveConfirmParams
): Promise<BotMoveDestinationReceipt> {
  const journal = resolveMigrationJournal(runtime)
  return journal.serialize(async () => {
    runtime.bots.assertEnabled()
    const entry = await journal.getDestination(params.moveId)
    if (!entry || entry.phase === 'aborted') {
      throw new Error('Staged migration not found on destination.')
    }
    assertAuthorizedImportToken(entry, params.transferToken)
    if (entry.manifestDigest !== params.manifestDigest) {
      throw new Error('Migration manifest digest mismatch during confirmation.')
    }
    if (entry.receipt && (entry.phase === 'confirming' || entry.phase === 'completed')) {
      return entry.receipt
    }
    const missingChunks = entry.manifest.chunks.filter((c) => !entry.receivedChunks[c.chunkId])
    if (missingChunks.length > 0) {
      throw new Error(`Cannot confirm move: ${missingChunks.length} chunk(s) not yet received.`)
    }

    const destHost = await resolveHostMigrationSummary(runtime)
    if (
      !entry.manifest.source.accountUserId ||
      !destHost.accountUserId ||
      entry.manifest.source.accountUserId !== destHost.accountUserId
    ) {
      throw new Error('Signed-in Orca account mismatch on destination.')
    }

    if (entry.phase === 'confirming' && !entry.receipt) {
      const staleProvisional = runtime.bots
        .list()
        .find(
          (b) =>
            b.id === entry.destinationBotId &&
            b.move?.phase === 'confirming' &&
            b.move.moveId === entry.moveId
        )
      if (staleProvisional) {
        await createBotControllerMigration(runtime.bots).deleteRetiredSource(
          staleProvisional.id,
          true
        )
      }
    }

    const requestedName = (params.destinationName ?? entry.destinationBotName).trim()
    const { collisions, destinationBotId, destinationName } = await computeImportCollisions(
      runtime,
      entry.manifest,
      requestedName,
      params.allowIdRemap
    )
    const { checklist, workspaceIdMap, workspaceKindMap } = buildImportChecklistForManifest(
      runtime,
      entry.manifest,
      params.workspaceResolutions
    )

    const now = Date.now()
    const committingEntry = {
      ...entry,
      phase: 'confirming' as const,
      destinationBotId,
      destinationBotName: destinationName,
      updatedAt: now
    }
    await journal.saveDestination(committingEntry)

    const { committedBot, sourceBotId } = await applyDestinationBotCommit({
      runtime,
      entry: committingEntry,
      destHost,
      destinationBotId,
      destinationName,
      preallocatedChatIdMap: collisions.remappedChatIds,
      checklist,
      workspaceIdMap,
      workspaceKindMap,
      now
    }).catch(async (error: unknown) => {
      await journal
        .saveDestination({ ...entry, phase: 'staged', updatedAt: Date.now() })
        .catch(() => undefined)
      throw error
    })

    const receipt: BotMoveDestinationReceipt = {
      moveId: entry.moveId,
      manifestDigest: entry.manifestDigest,
      sourceBotId,
      sourceInstallationId: entry.sourceInstallationId,
      destinationBotId: committedBot.id,
      destinationBotName: committedBot.name,
      destinationInstallationId: destHost.installationId,
      state: 'confirming',
      committedAt: now,
      checklist
    }
    await journal.saveDestination({
      ...committingEntry,
      destinationBotId: committedBot.id,
      destinationBotName: committedBot.name,
      receipt,
      committedAt: now,
      updatedAt: Date.now()
    })
    await journal.cleanupDir(entry.stagingDir)
    return receipt
  })
}

export async function reclaimBotMoveTransferToken(
  runtime: BotMigrationDestinationRuntime,
  params: { moveId: string; sourceInstallationId: string }
): Promise<{ transferToken: string; expiresAt: number }> {
  const journal = resolveMigrationJournal(runtime)
  return journal.serialize(async () => {
    const entry = await journal.getDestination(params.moveId)
    if (!entry || entry.phase === 'aborted') {
      throw new Error('Destination migration record not found.')
    }
    if (entry.sourceInstallationId !== params.sourceInstallationId) {
      throw new Error('Source installation ID mismatch during token reclaim.')
    }
    const transferToken = mintTransferToken()
    const expiresAt = Date.now() + BOT_MIGRATION_TRANSFER_TTL_MS
    await journal.saveDestination({
      ...entry,
      transferTokenHash: hashTransferToken(transferToken),
      expiresAt,
      updatedAt: Date.now()
    })
    return { transferToken, expiresAt }
  })
}

export async function activateBotMoveDestination(
  runtime: BotMigrationDestinationRuntime,
  params: BotMoveActivateParams
): Promise<BotMoveDestinationReceipt> {
  const journal = resolveMigrationJournal(runtime)
  const botMig = createBotControllerMigration(runtime.bots)
  return journal.serialize(async () => {
    const entry = await journal.getDestination(params.moveId)
    if (!entry || entry.phase === 'aborted') {
      throw new Error('Destination migration record not found.')
    }
    assertAuthorizedImportToken(entry, params.transferToken)
    if (entry.manifestDigest !== params.manifestDigest) {
      throw new Error('Manifest digest mismatch on destination activation.')
    }
    if (entry.phase === 'completed' && entry.receipt) {
      return entry.receipt
    }
    if (entry.phase !== 'confirming' || !entry.receipt) {
      throw new Error('Destination must be confirmed before activating.')
    }

    const now = Date.now()
    await botMig.applyMoveState(entry.destinationBotId, (current) => ({
      paused: entry.manifest.sourceWasPaused,
      move: {
        phase: 'moved-here',
        moveId: entry.moveId,
        peerInstallationId: entry.sourceInstallationId,
        peerComputerName: entry.sourceComputerName,
        sourceBotId: entry.sourceBotId,
        destinationBotId: entry.destinationBotId,
        sourceWasPaused: entry.manifest.sourceWasPaused,
        startedAt: entry.startedAt,
        updatedAt: now,
        completedAt: now,
        checklist: current.move?.checklist ?? entry.receipt?.checklist
      }
    }))

    const completedReceipt: BotMoveDestinationReceipt = {
      ...entry.receipt,
      state: 'completed'
    }
    await journal.saveDestination({
      ...entry,
      phase: 'completed',
      receipt: completedReceipt,
      completedAt: now,
      updatedAt: now
    })
    return completedReceipt
  })
}

export async function abortBotMoveDestination(
  runtime: BotMigrationDestinationRuntime,
  params: BotMoveAbortParams
): Promise<{ rolledBack: boolean }> {
  const journal = resolveMigrationJournal(runtime)
  return journal.serialize(async () => {
    const entry = await journal.getDestination(params.moveId)
    if (!entry) {
      return { rolledBack: false }
    }
    if (entry.phase === 'completed') {
      throw new Error('Cannot abort a completed bot move on destination.')
    }
    if (params.transferToken) {
      assertAuthorizedImportToken(entry, params.transferToken)
    }
    await journal.cleanupDir(entry.stagingDir)
    if (entry.phase === 'confirming') {
      const bot = runtime.bots.list().find((b) => b.id === entry.destinationBotId)
      if (bot && bot.move?.phase === 'confirming' && bot.move.moveId === entry.moveId) {
        await createBotControllerMigration(runtime.bots).deleteRetiredSource(bot.id, true)
      }
    }
    await journal.saveDestination({
      ...entry,
      phase: 'aborted',
      error: params.reason,
      updatedAt: Date.now()
    })
    return { rolledBack: true }
  })
}
