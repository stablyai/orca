// Destination commit phase applying staged home files, attachments, SQLite databases, and automations.

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import { sanitizeAgentSessionAttachmentName } from '../../../shared/agent-session/agent-session-attachments'
import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  BotMigrationHostSummary,
  BotMigrationManifest,
  BotMigrationSetupChecklist
} from '../../../shared/bots/bot-migration'
import { isAgentSessionAttachmentUploadId } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { createBotControllerMigration } from './bot-controller-migration'
import {
  resolveMigrationBotWorkStore,
  resolveRuntimeAttachmentRoot,
  resolveRuntimeProfileUserDataPath,
  resolveRuntimeStore
} from './bot-migration-host-info'
import {
  parseMigratedAutomations,
  parseMigratedBotDraft,
  parseMigratedItemsBundle,
  parseMigratedJournalBundle,
  parseMigratedWorkRows,
  parseRemappedLookAroundState,
  parseSettledMigrationRuns
} from './bot-migration-import-schemas'
import {
  resolveImportRecordStore,
  type BotMigrationDestinationRuntime
} from './bot-migration-import-state'
import { assembleStagedChunks } from './bot-migration-import-staging'
import type { DestinationMoveJournalEntry } from './bot-migration-journal-store'

async function writeBotMemoryHistoryRestored(
  runtime: BotMigrationDestinationRuntime,
  botId: string,
  rows: BotMigrationManifest['memoryHistory']
): Promise<void> {
  if (rows.length === 0) {
    return
  }
  await runtime.bots.memory.restoreHistory?.(botId, rows)
}

export async function applyDestinationBotCommit(args: {
  runtime: BotMigrationDestinationRuntime
  entry: DestinationMoveJournalEntry
  destHost: BotMigrationHostSummary
  destinationBotId: string
  destinationName: string
  preallocatedChatIdMap?: Readonly<Record<string, string>>
  checklist: BotMigrationSetupChecklist
  workspaceIdMap: Record<string, string>
  workspaceKindMap: Record<string, 'git-worktree' | 'folder'>
  now: number
}): Promise<{ committedBot: Bot; sourceBotId: string }> {
  const {
    runtime,
    entry,
    destHost,
    destinationBotId,
    destinationName,
    preallocatedChatIdMap,
    checklist,
    workspaceIdMap,
    workspaceKindMap,
    now
  } = args
  const botMig = createBotControllerMigration(runtime.bots)

  const homeFileBuffers = await assembleStagedChunks(runtime, entry, (c) =>
    c.kind === 'home-file' && c.relativePath ? c.relativePath : null
  )
  const stagedFiles = entry.manifest.homeFiles.map((meta) => {
    const bytes = homeFileBuffers.get(meta.relativePath)
    if (!bytes) {
      throw new Error(`Missing staged home file "${meta.relativePath}".`)
    }
    return { relativePath: meta.relativePath, bytes, sha256: meta.sha256 }
  })

  const attachmentBuffers = await assembleStagedChunks(runtime, entry, (c) =>
    c.kind === 'attachment' && c.relativePath ? c.relativePath : null
  )
  const journalMap = await assembleStagedChunks(runtime, entry, (c) =>
    c.kind === 'journal' ? 'journal' : null
  )
  const itemsMap = await assembleStagedChunks(runtime, entry, (c) =>
    c.kind === 'items' ? 'items' : null
  )
  const workMap = await assembleStagedChunks(runtime, entry, (c) =>
    c.kind === 'work' ? 'work' : null
  )

  const rawJournalBuf = journalMap.get('journal')
  const parsedJournalBundle = rawJournalBuf ? parseMigratedJournalBundle(rawJournalBuf) : null
  const hasJournalPayload = Boolean(
    parsedJournalBundle &&
    (parsedJournalBundle.records.length > 0 || Object.keys(parsedJournalBundle.tables).length > 0)
  )
  const recordStore = hasJournalPayload ? await resolveImportRecordStore(runtime) : null
  if (hasJournalPayload && !recordStore) {
    throw new Error('Destination chat store is unavailable; cannot import bot chat history.')
  }
  const attachmentRoot = resolveRuntimeAttachmentRoot(runtime)
  for (const [relKey, bytes] of attachmentBuffers) {
    const [uploadId, ...rest] = relKey.split('/')
    const rawName = rest.join('/')
    if (!isAgentSessionAttachmentUploadId(uploadId) || !rawName) {
      throw new Error(`Invalid staged attachment path "${relKey}".`)
    }
    const safeName = sanitizeAgentSessionAttachmentName(rawName)
    const dir = join(attachmentRoot, uploadId)
    await mkdir(dir, { recursive: true })
    const destFile = join(dir, safeName)
    await writeFileDurable(durableWriteTempPath(destFile), destFile, bytes)
  }

  const rawSource = entry.manifest.sourceBot
  const sourceBotId = String(rawSource.id ?? entry.sourceBotId)
  const sourceHomeWorkspaceId =
    typeof rawSource.folderWorkspaceId === 'string' ? rawSource.folderWorkspaceId : ''

  const destBotDraft = parseMigratedBotDraft(rawSource, {
    id: destinationBotId,
    name: destinationName,
    projectId:
      typeof rawSource.projectId === 'string' && !checklist.missingProjectId
        ? rawSource.projectId
        : undefined,
    skillProjects: Array.isArray(rawSource.skillProjects)
      ? rawSource.skillProjects.filter(
          (id): id is string =>
            typeof id === 'string' && !(checklist.missingSkillProjectIds ?? []).includes(id)
        )
      : undefined,
    move: {
      phase: 'confirming',
      moveId: entry.moveId,
      peerInstallationId: entry.sourceInstallationId,
      peerComputerName: entry.sourceComputerName,
      sourceBotId,
      destinationBotId,
      sourceWasPaused: entry.manifest.sourceWasPaused,
      startedAt: entry.startedAt,
      updatedAt: now,
      checklist
    },
    updatedAt: now
  })

  const committedBot = await botMig.installMigratedBot({
    botDraft: destBotDraft,
    stagedFiles
  })

  const store = resolveRuntimeStore(runtime)
  let insertedAutomationIds: string[] = []
  try {
    const destHomeWorkspacePath =
      store?.getFolderWorkspaces?.().find((ws) => ws.id === committedBot.folderWorkspaceId)
        ?.folderPath ?? join(resolveRuntimeProfileUserDataPath(runtime), committedBot.folder)

    let chatIdMap: Record<string, string> = {}
    if (parsedJournalBundle && recordStore && hasJournalPayload) {
      const importResult = await recordStore.botMigration.import({
        bundle: parsedJournalBundle,
        moveId: entry.moveId,
        movedAt: now,
        sourceComputerName: entry.sourceComputerName,
        sourceHomeFolderWorkspaceId: sourceHomeWorkspaceId,
        destinationHomeFolderWorkspaceId: committedBot.folderWorkspaceId,
        destinationHomePath: destHomeWorkspacePath,
        workspaceIdMap,
        workspaceKindMap,
        destinationAttachmentRoot: attachmentRoot,
        ...(preallocatedChatIdMap ? { preallocatedChatIdMap } : {})
      })
      chatIdMap = importResult.chatIdMap
    }

    if (committedBot.chatSessionId && chatIdMap[committedBot.chatSessionId]) {
      const remappedHomeChat = chatIdMap[committedBot.chatSessionId]
      const latest = runtime.bots.list().find((b) => b.id === committedBot.id)
      if (latest) {
        store?.saveBot?.({ ...latest, chatSessionId: remappedHomeChat, updatedAt: Date.now() })
      }
    }

    const existingAutoIds = new Set(runtime.listAutomations().map((item) => item.id))
    const automationIdMap: Record<string, string> = {}
    const importedAutomations: Automation[] = []
    for (const auto of parseMigratedAutomations(entry.manifest.automations)) {
      let destAutoId = auto.id
      if (existingAutoIds.has(destAutoId)) {
        const base = `${auto.id}-m-${entry.moveId.slice(0, 6)}`
        destAutoId = base
        let n = 2
        while (existingAutoIds.has(destAutoId)) {
          destAutoId = `${base}-${n++}`
        }
      }
      existingAutoIds.add(destAutoId)
      automationIdMap[auto.id] = destAutoId

      const mappedWsId =
        auto.workspaceId === null
          ? null
          : auto.workspaceId === sourceHomeWorkspaceId
            ? committedBot.folderWorkspaceId
            : (workspaceIdMap[auto.workspaceId] ?? null)

      const mappedBotChat = auto.bot?.chat
        ? {
            ...auto.bot.chat,
            sessionId: chatIdMap[auto.bot.chat.sessionId] ?? auto.bot.chat.sessionId
          }
        : undefined

      importedAutomations.push({
        ...auto,
        id: destAutoId,
        executionTargetType: 'local',
        executionTargetId: 'local',
        executionTargetGeneration: undefined,
        schedulerOwner: 'local_host_service',
        enabled: false,
        timezone: auto.timezoneExplicit ? auto.timezone : destHost.timezone,
        workspaceId: mappedWsId,
        ...(mappedWsId === null ? { projectId: '', runContext: null } : {}),
        nextRunAt: Math.max(auto.nextRunAt, now + 86_400_000),
        updatedAt: now,
        ...(auto.bot
          ? {
              bot: {
                ...auto.bot,
                botId: committedBot.id,
                ...(mappedBotChat ? { chat: mappedBotChat } : {})
              }
            }
          : {})
      })
    }

    const importedRuns = parseSettledMigrationRuns(entry.manifest.automationRuns, automationIdMap)
    store?.importMigratedBotAutomations?.(importedAutomations, importedRuns)
    insertedAutomationIds = importedAutomations.map((auto) => auto.id)

    const itemsBuf = itemsMap.get('items')
    let itemUidMap: Record<string, string> = {}
    if (itemsBuf) {
      const itemsBundle = parseMigratedItemsBundle(itemsBuf)
      const itemsResult = await runtime.botItems.store().importBotMigration({
        bundle: itemsBundle,
        sourceBotId,
        destinationBotId: committedBot.id,
        chatIdMap,
        automationIdMap,
        destinationAttachmentRoot: attachmentRoot
      })
      itemUidMap = itemsResult.itemUidMap
    }

    if (committedBot.itemActivityMarks && Object.keys(itemUidMap).length > 0) {
      const remappedMarks: NonNullable<Bot['itemActivityMarks']> = {}
      for (const [uid, mark] of Object.entries(committedBot.itemActivityMarks)) {
        remappedMarks[itemUidMap[uid] ?? uid] = mark
      }
      const latest = runtime.bots.list().find((b) => b.id === committedBot.id)
      if (latest) {
        store?.saveBot?.({ ...latest, itemActivityMarks: remappedMarks })
      }
    }

    const workBuf = workMap.get('work')
    if (workBuf) {
      await resolveMigrationBotWorkStore(runtime).importBotMigration({
        rows: parseMigratedWorkRows(workBuf),
        sourceBotId,
        destinationBotId: committedBot.id,
        sourceHostLabel: entry.sourceComputerName,
        chatIdMap,
        importedAt: now
      })
    }

    const remappedMemoryHistory = entry.manifest.memoryHistory.map((row) =>
      'sessionId' in row.by && chatIdMap[row.by.sessionId]
        ? { ...row, by: { ...row.by, sessionId: chatIdMap[row.by.sessionId] } }
        : row
    )
    await writeBotMemoryHistoryRestored(runtime, committedBot.id, remappedMemoryHistory)

    const nextLookAround = parseRemappedLookAroundState(
      entry.manifest.lookAroundState,
      chatIdMap,
      now
    )
    if (nextLookAround) {
      runtime.lookAround.update(committedBot.id, () => ({ state: nextLookAround, result: true }))
      await (runtime.lookAround.flushDurable
        ? runtime.lookAround.flushDurable()
        : runtime.lookAround.flushed())
    }
    await store?.flushPendingOrThrowAsync?.({ drainToStableGeneration: false })
  } catch (error) {
    for (const autoId of insertedAutomationIds) {
      try {
        store?.deleteAutomation?.(autoId)
      } catch {
        // Best-effort cleanup of imported automations on partial failure.
      }
    }
    runtime.lookAround.forget?.(committedBot.id)
    await botMig.deleteRetiredSource(committedBot.id, true).catch(() => {})
    throw error
  }

  return { committedBot, sourceBotId }
}
