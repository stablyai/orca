// Bundle/chunk builder and full session discovery helpers for bot migration export.

import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { BotToolServerSchema } from '../../../shared/bot-tools'
import type { Bot } from '../../../shared/bot-types'
import {
  BOT_MIGRATION_CHUNK_BYTES,
  BOT_MIGRATION_MAX_ATTACHMENTS,
  BOT_MIGRATION_MAX_TOTAL_HOME_BYTES,
  type BotMigrationChunkEntry
} from '../../../shared/bots/bot-migration'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isAgentSessionAttachmentPartFile } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import { collectBotSessionIds } from '../../runtime/rpc/methods/bots-delete-cleanup'
import type { BotItemsRemote } from '../bot-items-ops'
import { readBotToolCredentialsReader } from '../bot-tool-credentials-async'
import { botToolsPath } from '../bot-tools-path'
import type { BotWorkRow } from '../bot-work-store'
import {
  resolveMigrationBotWorkStore,
  resolveRuntimeAttachmentRoot,
  type MigrationHostRuntime
} from './bot-migration-host-info'

export type ExportBundleDiscoveryRuntime = MigrationHostRuntime & {
  botItems: { store: () => Pick<BotItemsRemote, 'exportBotMigration'> }
  listAutomations: () => readonly Automation[]
  listAutomationRuns: () => readonly AutomationRun[]
  openedAgentSessionRecordStore?: () => AgentSessionRecordStore | null
  openAgentSessionRecordStore?: () => Promise<AgentSessionRecordStore>
}

export async function resolveMigrationRecordStore(
  runtime: Pick<
    ExportBundleDiscoveryRuntime,
    'openedAgentSessionRecordStore' | 'openAgentSessionRecordStore'
  >
): Promise<AgentSessionRecordStore | null> {
  return (
    runtime.openedAgentSessionRecordStore?.() ??
    (await runtime.openAgentSessionRecordStore?.()) ??
    getStructuredAgentSessionHost()?.deps.store ??
    null
  )
}

export function collectSessionWorkspaces(
  recordStore: AgentSessionRecordStore | null,
  sessionIds: readonly string[]
): string[] {
  if (!recordStore) {
    return []
  }
  const workspaces: string[] = []
  for (const sid of sessionIds) {
    const rec = recordStore.getRecord(sid)
    if (rec?.location.workspaceId) {
      workspaces.push(rec.location.workspaceId)
    }
  }
  return workspaces
}

export async function collectMigrationBotSessionIds(
  runtime: ExportBundleDiscoveryRuntime,
  bot: Bot,
  recordStore: AgentSessionRecordStore | null,
  options?: {
    workRows?: readonly BotWorkRow[]
    itemRows?: readonly Record<string, unknown>[]
  }
): Promise<string[]> {
  const queue: string[] = [...collectBotSessionIds(bot)]
  const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
  if (recordStore) {
    for (const record of recordStore.listRecords()) {
      const ws = record.location.workspaceId
      if (ws === bot.folderWorkspaceId || ws === homeKey) {
        queue.push(record.sessionId)
      }
    }
  }
  const workRows =
    options?.workRows ??
    (await resolveMigrationBotWorkStore(runtime)
      .exportBotMigration(bot.id)
      .catch(() => []))
  for (const row of workRows) {
    if (row.address.source === 'chat' && row.address.externalId) {
      queue.push(row.address.externalId)
    }
  }
  let itemRows = options?.itemRows
  if (!itemRows) {
    const itemsBundle = await runtime.botItems
      .store()
      .exportBotMigration(bot.id, resolveRuntimeAttachmentRoot(runtime))
      .catch(() => null)
    itemRows = itemsBundle?.items ?? []
  }
  for (const row of itemRows) {
    if (typeof row.chat_id === 'string' && row.chat_id) {
      queue.push(row.chat_id)
    }
  }
  const botAutoIds = new Set(
    runtime
      .listAutomations()
      .filter((automation) => automation.bot?.botId === bot.id)
      .map((automation) => automation.id)
  )
  for (const run of runtime.listAutomationRuns()) {
    if (botAutoIds.has(run.automationId) && run.chatSessionId) {
      queue.push(run.chatSessionId)
    }
  }
  const ids = new Set<string>()
  while (queue.length > 0) {
    const sessionId = queue.pop()
    if (!sessionId || ids.has(sessionId)) {
      continue
    }
    ids.add(sessionId)
    if (recordStore) {
      for (const prior of recordStore.listClearedFrom(sessionId)) {
        if (prior && !ids.has(prior)) {
          queue.push(prior)
        }
      }
    }
  }
  return [...ids]
}

export function splitBufferChunks(
  prefix: string,
  kind: BotMigrationChunkEntry['kind'],
  data: Buffer,
  relativePath?: string
): { entry: BotMigrationChunkEntry; bytes: Buffer }[] {
  if (data.length === 0) {
    const sha256 = createHash('sha256').update(data).digest('hex')
    return [
      {
        entry: {
          chunkId: `${prefix}#0`,
          kind,
          ...(relativePath ? { relativePath } : {}),
          bytes: 0,
          sha256
        },
        bytes: data
      }
    ]
  }
  const chunks: { entry: BotMigrationChunkEntry; bytes: Buffer }[] = []
  let part = 0
  for (let offset = 0; offset < data.length; offset += BOT_MIGRATION_CHUNK_BYTES) {
    const slice = data.subarray(offset, Math.min(offset + BOT_MIGRATION_CHUNK_BYTES, data.length))
    const sha256 = createHash('sha256').update(slice).digest('hex')
    chunks.push({
      entry: {
        chunkId: `${prefix}#${part}`,
        kind,
        ...(relativePath ? { relativePath } : {}),
        bytes: slice.length,
        sha256
      },
      bytes: slice
    })
    part++
  }
  return chunks
}

export async function collectMigrationAttachments(
  attachmentRoot: string,
  uploadIds: readonly string[]
): Promise<{
  chunks: { entry: BotMigrationChunkEntry; bytes: Buffer }[]
  attachmentCount: number
}> {
  const uniqueUploads = [...new Set(uploadIds)]
  if (uniqueUploads.length > BOT_MIGRATION_MAX_ATTACHMENTS) {
    throw new Error(`Bot references too many attachments (${uniqueUploads.length}).`)
  }
  const result: { entry: BotMigrationChunkEntry; bytes: Buffer }[] = []
  let attachmentCount = 0
  let totalBytes = 0
  const isNotFound = (error: unknown): boolean =>
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')

  for (const uploadId of uniqueUploads) {
    if (!/^[0-9a-f-]{36}$/i.test(uploadId)) {
      continue
    }
    const uploadDir = join(attachmentRoot, uploadId)
    let dirNames: string[]
    try {
      dirNames = await readdir(uploadDir)
    } catch (error) {
      if (isNotFound(error)) {
        continue
      }
      throw error
    }
    for (const fileName of dirNames.sort()) {
      if (isAgentSessionAttachmentPartFile(fileName)) {
        continue
      }
      const fullPath = join(uploadDir, fileName)
      let info: Awaited<ReturnType<typeof lstat>>
      try {
        info = await lstat(fullPath)
      } catch (error) {
        if (isNotFound(error)) {
          continue
        }
        throw error
      }
      if (info.isSymbolicLink() || !info.isFile()) {
        continue
      }
      totalBytes += info.size
      if (totalBytes > BOT_MIGRATION_MAX_TOTAL_HOME_BYTES) {
        throw new Error('Bot attachments exceed maximum transfer payload size limit.')
      }
      const bytes = await readFile(fullPath)
      attachmentCount++
      result.push(
        ...splitBufferChunks(
          `att:${uploadId}:${fileName}`,
          'attachment',
          bytes,
          `${uploadId}/${fileName}`
        )
      )
    }
  }
  return { chunks: result, attachmentCount }
}

const MigrationToolsFile = lazyZodSchema(() => z.object({ servers: z.array(z.unknown()) }))

export async function readMigrationBotToolsSummary(
  folder: string
): Promise<{ serverNames: string[]; hadToolCredentials: boolean }> {
  try {
    const raw = await readFile(botToolsPath(folder), 'utf8')
    const parsedFile = MigrationToolsFile.safeParse(JSON.parse(raw))
    if (!parsedFile.success) {
      return { serverNames: [], hadToolCredentials: false }
    }
    const servers = parsedFile.data.servers.flatMap((entry) => {
      const parsed = BotToolServerSchema.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    })
    const reader = await readBotToolCredentialsReader(folder, servers)
    const hadToolCredentials = servers.some(
      (server) =>
        'url' in server &&
        (Object.keys(server.headers ?? {}).length > 0 ||
          Boolean(server.credential && reader.has(server.credential)))
    )
    return { serverNames: servers.map((server) => server.name), hadToolCredentials }
  } catch {
    return { serverNames: [], hadToolCredentials: false }
  }
}
