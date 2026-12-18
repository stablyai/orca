// Snapshot creation and verified chunk streaming extracted from bot-migration-export.

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import { BOT_AVATAR_FILE } from '../../../shared/bot-avatar'
import {
  BOT_MIGRATION_FORMAT_VERSION,
  BOT_MIGRATION_MAX_AUTOMATION_RUNS,
  BOT_MIGRATION_MAX_AUTOMATIONS,
  BOT_MIGRATION_MAX_CHATS,
  BOT_MIGRATION_MAX_ITEMS,
  BOT_MIGRATION_MAX_WORK_RECORDS,
  BOT_MIGRATION_MAX_WORKSPACES,
  botMigrationManifestHashInput,
  BotMigrationManifestSchema,
  type BotMigrationChunkEntry,
  type BotMigrationManifest
} from '../../../shared/bots/bot-migration'
import { isFinalAutomationRunStatus } from '../../../shared/automations/history/automation-run'
import type {
  BotMoveChunkPayload,
  BotMoveSnapshotParams
} from '../../../shared/rpc-contract/bots-move-params'
import { botHomeFolder } from '../bot-home'
import {
  encodeBundleRowsJson,
  type JournalBotMigrationBundle
} from '../../native-chat/agent-session-journal/journal-bot-migration-codec'
import { collectBotQuiescenceBlockers } from './bot-migration-fence'
import {
  resolveHostMigrationSummary,
  resolveMigrationBotWorkStore,
  resolveMigrationJournal,
  resolveRuntimeAttachmentRoot
} from './bot-migration-host-info'
import { scanBotHomeForMigration } from './bot-migration-home-transfer'
import {
  collectMigrationAttachments,
  collectMigrationBotSessionIds,
  collectSessionWorkspaces,
  readMigrationBotToolsSummary,
  resolveMigrationRecordStore,
  splitBufferChunks
} from './bot-migration-export-bundle'
import { collectBotLinkedWorkspaces } from './bot-migration-workspaces'
import type { BotMigrationSourceRuntime } from './bot-migration-export'

function requireBot(runtime: BotMigrationSourceRuntime, botId: string): Bot {
  runtime.bots.assertEnabled()
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  return bot
}

function resolveBotHomeDir(runtime: BotMigrationSourceRuntime, bot: Pick<Bot, 'folder'>): string {
  return runtime.overrideBotsRoot
    ? botHomeFolder(bot, runtime.overrideBotsRoot)
    : botHomeFolder(bot)
}

/** Builds a frozen deterministic snapshot & chunk index for the fenced bot. */
export async function snapshotBotMoveSource(
  runtime: BotMigrationSourceRuntime,
  params: BotMoveSnapshotParams
): Promise<{ manifest: BotMigrationManifest; manifestDigest: string }> {
  const journal = resolveMigrationJournal(runtime)
  return journal.serialize(async () => {
    const bot = requireBot(runtime, params.botId)
    const entry = await journal.getSource(params.moveId)
    if (!entry || entry.sourceBotId !== bot.id || entry.phase === 'aborted') {
      throw new Error('Move reservation not found on source host.')
    }
    if (entry.phase === 'moved') {
      throw new Error('This bot has already completed its move.')
    }
    if (entry.phase === 'snapshot-ready' && entry.manifestDigest) {
      try {
        const existingManifestRaw = await readFile(join(entry.snapshotDir, 'manifest.json'), 'utf8')
        const parsed = BotMigrationManifestSchema.safeParse(JSON.parse(existingManifestRaw))
        if (parsed.success && parsed.data.chunks.every((c) => entry.chunkIndex[c.chunkId])) {
          return { manifest: parsed.data, manifestDigest: entry.manifestDigest }
        }
      } catch {
        // Fallback to rebuilding the snapshot into a fresh staging directory if unreadable.
      }
    }

    const blockers = await collectBotQuiescenceBlockers(runtime, bot)
    if (blockers.length > 0) {
      throw new Error(`Cannot snapshot while bot has active work: ${blockers[0].label}.`)
    }

    const homeDir = resolveBotHomeDir(runtime, bot)
    const homeScan = await scanBotHomeForMigration(homeDir)
    if (homeScan.unsafeEntries.length > 0) {
      throw new Error(homeScan.unsafeEntries[0].reason)
    }

    const host = await resolveHostMigrationSummary(runtime)
    const attachmentRoot = resolveRuntimeAttachmentRoot(runtime)
    const recordStore = await resolveMigrationRecordStore(runtime)

    const itemsBundle = await runtime.botItems.store().exportBotMigration(bot.id, attachmentRoot)
    if (itemsBundle.items.length > BOT_MIGRATION_MAX_ITEMS) {
      throw new Error(`Bot exceeds item limit (${itemsBundle.items.length}).`)
    }

    const workRows = await resolveMigrationBotWorkStore(runtime).exportBotMigration(bot.id)
    if (workRows.length > BOT_MIGRATION_MAX_WORK_RECORDS) {
      throw new Error(`Bot exceeds work record limit (${workRows.length}).`)
    }

    const sessionIds = await collectMigrationBotSessionIds(runtime, bot, recordStore, {
      workRows,
      itemRows: itemsBundle.items
    })
    if (sessionIds.length > BOT_MIGRATION_MAX_CHATS) {
      throw new Error(`Bot has too many chats (${sessionIds.length}) to migrate in one bundle.`)
    }

    if (sessionIds.length > 0 && !recordStore) {
      throw new Error('Source chat store is unavailable; cannot export bot chat history.')
    }
    let journalBundle: JournalBotMigrationBundle = {
      records: [],
      tables: {},
      attachmentUploadIds: [],
      sourceAttachmentRoot: attachmentRoot
    }
    if (recordStore) {
      journalBundle = await recordStore.botMigration.export(sessionIds, attachmentRoot)
    }

    const memoryHistory = await runtime.bots.memory.history(bot.id)
    const lookAroundState = runtime.lookAround.get(bot.id)
    const { serverNames: ownToolServerNames, hadToolCredentials } =
      await readMigrationBotToolsSummary(homeDir)

    const botAutomations = runtime
      .listAutomations()
      .filter((automation) => automation.bot?.botId === bot.id)
    if (botAutomations.length > BOT_MIGRATION_MAX_AUTOMATIONS) {
      throw new Error(`Bot exceeds automation limit (${botAutomations.length}).`)
    }
    const autoIds = new Set(botAutomations.map((a) => a.id))
    const settledRuns = runtime
      .listAutomationRuns()
      .filter((run) => autoIds.has(run.automationId) && isFinalAutomationRunStatus(run.status))
      .slice(-BOT_MIGRATION_MAX_AUTOMATION_RUNS)

    const extraWorkspaces = collectSessionWorkspaces(recordStore, sessionIds)
    const linkedWorkspaces = collectBotLinkedWorkspaces(
      runtime,
      bot,
      host.computerName,
      extraWorkspaces
    )
    if (linkedWorkspaces.length > BOT_MIGRATION_MAX_WORKSPACES) {
      throw new Error(
        `Bot references ${linkedWorkspaces.length} linked workspaces, exceeding the maximum of ${BOT_MIGRATION_MAX_WORKSPACES}.`
      )
    }

    const chunkItems: { entry: BotMigrationChunkEntry; bytes: Buffer }[] = []
    for (let i = 0; i < homeScan.files.length; i++) {
      const file = homeScan.files[i]
      const bytes = await readFile(file.absolutePath)
      const digest = createHash('sha256').update(bytes).digest('hex')
      if (digest !== file.entry.sha256) {
        throw new Error(
          `Home file "${file.entry.relativePath}" changed during snapshot creation; retry.`
        )
      }
      chunkItems.push(
        ...splitBufferChunks(`home:${i}`, 'home-file', bytes, file.entry.relativePath)
      )
    }

    const attachments = await collectMigrationAttachments(attachmentRoot, [
      ...journalBundle.attachmentUploadIds,
      ...itemsBundle.attachmentUploadIds
    ])
    chunkItems.push(...attachments.chunks)

    const serializableJournal = {
      ...journalBundle,
      tables: Object.fromEntries(
        Object.entries(journalBundle.tables).map(([table, rows]) => [
          table,
          encodeBundleRowsJson(rows ?? [])
        ])
      )
    }
    chunkItems.push(
      ...splitBufferChunks(
        'journal',
        'journal',
        Buffer.from(JSON.stringify(serializableJournal), 'utf8')
      ),
      ...splitBufferChunks('items', 'items', Buffer.from(JSON.stringify(itemsBundle), 'utf8')),
      ...splitBufferChunks('work', 'work', Buffer.from(JSON.stringify(workRows), 'utf8'))
    )

    const snapshotDir = journal.sourceSnapshotDir(params.moveId)
    const tempSnapshotDir = `${snapshotDir}.tmp-${Date.now()}`
    const chunkIndex: Record<string, { file: string; sha256: string; bytes: number }> = {}
    try {
      await mkdir(tempSnapshotDir, { recursive: true, mode: 0o700 })
      for (const chunk of chunkItems) {
        const file = await journal.writeChunkPayload(
          tempSnapshotDir,
          chunk.entry.chunkId,
          chunk.bytes
        )
        chunkIndex[chunk.entry.chunkId] = {
          file,
          sha256: chunk.entry.sha256,
          bytes: chunk.bytes.length
        }
      }

      const { move: _stripMove, ...cleanBot } = bot
      const manifest: BotMigrationManifest = {
        version: BOT_MIGRATION_FORMAT_VERSION,
        moveId: params.moveId,
        exportedAt: Date.now(),
        source: host,
        destination: {
          installationId: entry.destinationInstallationId,
          computerName: entry.destinationComputerName
        },
        sourceBot: {
          ...cleanBot,
          paused: entry.sourceWasPaused,
          ...(hadToolCredentials ? { __hadLocalToolCredentials: true } : {}),
          ...(ownToolServerNames.length > 0 ? { __ownToolServerNames: ownToolServerNames } : {})
        },
        sourceWasPaused: entry.sourceWasPaused,
        homeFiles: homeScan.files.map((item) => item.entry),
        hasAvatarPng: homeScan.files.some((item) => item.entry.relativePath === BOT_AVATAR_FILE),
        memoryHistory,
        lookAroundState,
        sourceChatIds: sessionIds,
        attachmentCount: attachments.attachmentCount,
        itemCount: itemsBundle.items.length,
        itemEventCount: itemsBundle.itemEvents.length,
        workRecordCount: workRows.length,
        automations: botAutomations.map((item) => ({ ...item })),
        automationRuns: settledRuns.map((item) => ({ ...item })),
        linkedWorkspaces,
        chunks: chunkItems.map((c) => c.entry),
        totalPayloadBytes: chunkItems.reduce((sum, c) => sum + c.bytes.length, 0)
      }

      const manifestDigest = createHash('sha256')
        .update(botMigrationManifestHashInput(manifest))
        .digest('hex')

      await writeFile(join(tempSnapshotDir, 'manifest.json'), JSON.stringify(manifest), {
        encoding: 'utf8',
        mode: 0o600
      })
      await journal.cleanupDir(snapshotDir)
      await rename(tempSnapshotDir, snapshotDir)
      await journal.saveSource({
        ...entry,
        phase: 'snapshot-ready',
        manifestDigest,
        chunkIndex,
        updatedAt: Date.now()
      })

      return { manifest, manifestDigest }
    } catch (error) {
      await rm(tempSnapshotDir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  })
}

export async function readBotMoveChunkSource(
  runtime: BotMigrationSourceRuntime,
  params: { moveId: string; botId: string; chunkId: string }
): Promise<BotMoveChunkPayload> {
  const journal = resolveMigrationJournal(runtime)
  const entry = await journal.getSource(params.moveId)
  if (!entry || entry.sourceBotId !== params.botId || entry.phase === 'aborted') {
    throw new Error('Move snapshot not found.')
  }
  const chunk = entry.chunkIndex[params.chunkId]
  if (!chunk) {
    throw new Error(`Chunk "${params.chunkId}" does not exist in snapshot.`)
  }
  const bytes = await journal.readChunkPayload(entry.snapshotDir, chunk.file)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (sha256 !== chunk.sha256) {
    throw new Error(`Source snapshot chunk "${params.chunkId}" failed integrity check.`)
  }
  return {
    moveId: params.moveId,
    chunkId: params.chunkId,
    sha256,
    bytes: bytes.length,
    dataBase64: bytes.toString('base64')
  }
}
