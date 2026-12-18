// Runtime validation and Zod parsers for staged migration bundles and restored bot records.

import * as z from 'zod'
import type { Bot } from '../../../shared/bot-types'
import { BotSchema } from '../../../shared/bots/bot-record-schemas'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  CONNECTOR_SOURCES,
  type ConnectorSource
} from '../../../shared/connectors/external-conversation-link'
import {
  decodeBundleRowsJson,
  JOURNAL_BOT_MIGRATION_SESSION_TABLES,
  type JournalBotMigrationBundle,
  type JournalBotMigrationRow,
  type JournalBotMigrationTableName
} from '../../native-chat/agent-session-journal/journal-bot-migration-codec'
import { BotLookSchema } from '../bot-look-around-store'
import type { BotLookState } from '../bot-look-around-state'
import { BOT_WORK_CLOSE_REASONS } from '../bot-work-rows'
import type { BotWorkRow } from '../bot-work-store'
import type { BotItemsMigrationBundle, RawSqliteRow } from './bot-migration-sqlite'

const SqliteScalarSchema = lazyZodSchema(() => z.union([z.string(), z.number(), z.null()]))
const RawSqliteRowSchema: z.ZodType<RawSqliteRow> = lazyZodSchema(() =>
  z.record(z.string(), SqliteScalarSchema)
)

const JournalBundleSchema = lazyZodSchema(() =>
  z.object({
    records: z.array(z.object({ sessionId: z.string(), recordJson: z.string() })),
    tables: z.record(z.string(), z.array(z.unknown())),
    attachmentUploadIds: z.array(z.string()),
    sourceAttachmentRoot: z.string()
  })
)

const ItemsBundleSchema: z.ZodType<BotItemsMigrationBundle> = lazyZodSchema(() =>
  z.object({
    items: z.array(RawSqliteRowSchema),
    itemLinks: z.array(RawSqliteRowSchema),
    itemEvents: z.array(RawSqliteRowSchema),
    itemWaitingAsks: z.array(RawSqliteRowSchema),
    prWatches: z.array(RawSqliteRowSchema),
    attachmentUploadIds: z.array(z.string()),
    sourceAttachmentRoot: z.string()
  })
)

const WorkRowSchema = lazyZodSchema(() =>
  z.object({
    rowId: z.string().min(1),
    generation: z.number(),
    botId: z.string().min(1),
    address: z.object({
      source: z.enum([...CONNECTOR_SOURCES, 'chat']),
      externalId: z.string().min(1)
    }),
    taskId: z.string().min(1),
    dispatchId: z.string().min(1),
    host: z.string().min(1),
    askedInApp: z.boolean(),
    current: z.boolean(),
    createdAt: z.number(),
    closedAt: z.number().nullable(),
    closeReason: z.enum(BOT_WORK_CLOSE_REASONS).nullable()
  })
)

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMigratedAutomation(value: unknown): value is Automation {
  return (
    isPlainRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.name === 'string' &&
    typeof value.prompt === 'string' &&
    typeof value.agentId === 'string' &&
    typeof value.timezone === 'string' &&
    typeof value.nextRunAt === 'number'
  )
}

function isMigratedAutomationRun(value: unknown): value is AutomationRun {
  return (
    isPlainRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.automationId === 'string' &&
    value.automationId.length > 0 &&
    typeof value.status === 'string'
  )
}

function isConnectorSource(value: unknown): value is ConnectorSource {
  return CONNECTOR_SOURCES.some((source) => source === value)
}

export function parseMigratedJournalBundle(buf: Buffer): JournalBotMigrationBundle {
  const parsedRaw = JournalBundleSchema.parse(JSON.parse(buf.toString('utf8')))
  const tables: Partial<Record<JournalBotMigrationTableName, JournalBotMigrationRow[]>> = {}
  for (const [table, rows] of Object.entries(parsedRaw.tables)) {
    const known = JOURNAL_BOT_MIGRATION_SESSION_TABLES.find((entry) => entry === table)
    if (known) {
      tables[known] = decodeBundleRowsJson(rows)
    }
  }
  return {
    records: parsedRaw.records,
    tables,
    attachmentUploadIds: parsedRaw.attachmentUploadIds,
    sourceAttachmentRoot: parsedRaw.sourceAttachmentRoot
  }
}

export function parseMigratedItemsBundle(buf: Buffer): BotItemsMigrationBundle {
  return ItemsBundleSchema.parse(JSON.parse(buf.toString('utf8')))
}

export function parseMigratedWorkRows(buf: Buffer): BotWorkRow[] {
  const rawList = z.array(WorkRowSchema).parse(JSON.parse(buf.toString('utf8')))
  return rawList.map((row) => ({
    ...row,
    address:
      row.address.source === 'chat'
        ? { source: 'chat', externalId: row.address.externalId }
        : {
            source: isConnectorSource(row.address.source) ? row.address.source : 'github',
            externalId: row.address.externalId
          }
  }))
}

export function parseMigratedBotDraft(
  sourceBot: Record<string, unknown>,
  overrides: {
    id: string
    name: string
    projectId: string | undefined
    skillProjects: string[] | undefined
    move: NonNullable<Bot['move']>
    updatedAt: number
  }
): Omit<Bot, 'folder' | 'folderWorkspaceId'> {
  const {
    __hadLocalToolCredentials: _ignoredCredFlag,
    __ownToolServerNames: _ignoredOwnTools,
    folder: _oldFolder,
    folderWorkspaceId: _oldHomeWsId,
    projectSecretGrants: _dropSecretGrants,
    homes: _oldHomes,
    shares: _oldShares,
    sharedFrom: _oldSharedFrom,
    handedPairedWorkspaces: _oldHanded,
    google: rawGoogle,
    ...preserved
  } = sourceBot

  const validated = BotSchema.parse({
    ...preserved,
    ...(typeof rawGoogle === 'boolean' ? { google: rawGoogle } : {}),
    id: overrides.id,
    hostId: 'local',
    folder: 'staged-home',
    folderWorkspaceId: 'staged-ws',
    name: overrides.name,
    paused: true,
    ...(overrides.projectId !== undefined ? { projectId: overrides.projectId } : {}),
    ...(overrides.skillProjects !== undefined ? { skillProjects: overrides.skillProjects } : {}),
    move: overrides.move,
    updatedAt: overrides.updatedAt
  })

  if (overrides.projectId === undefined) {
    delete validated.projectId
  }
  if (overrides.skillProjects === undefined) {
    delete validated.skillProjects
  }
  const { folder: _f, folderWorkspaceId: _fw, ...draft } = validated
  return draft
}

export function parseMigratedAutomations(
  rawList: readonly Record<string, unknown>[]
): Automation[] {
  const out: Automation[] = []
  for (const item of rawList) {
    if (!isMigratedAutomation(item)) {
      throw new Error('Migration manifest contains an invalid automation definition.')
    }
    out.push(item)
  }
  return out
}

export function parseSettledMigrationRuns(
  rawList: readonly Record<string, unknown>[],
  automationIdMap: Readonly<Record<string, string>>
): AutomationRun[] {
  const out: AutomationRun[] = []
  for (const item of rawList) {
    if (!isMigratedAutomationRun(item) || !isFinalAutomationRunStatus(item.status)) {
      continue
    }
    out.push({
      ...item,
      automationId: automationIdMap[item.automationId] ?? item.automationId
    })
  }
  return out
}

export function parseRemappedLookAroundState(
  rawState: unknown,
  chatIdMap: Readonly<Record<string, string>>,
  now: number
): BotLookState | null {
  if (!isPlainRecord(rawState)) {
    return null
  }
  const parsed = BotLookSchema.parse(rawState)
  const remapRuns = (runs: BotLookState['runs']): BotLookState['runs'] =>
    runs.map((run) => ({
      ...run,
      sessionId: chatIdMap[run.sessionId] ?? run.sessionId,
      ...(run.endedAt === undefined ? { endedAt: now, error: 'Moved to new computer' } : {})
    }))

  return {
    ...parsed,
    runs: remapRuns(parsed.runs),
    suggestions: parsed.suggestions.map((suggestion) => ({
      ...suggestion,
      runSessionId: chatIdMap[suggestion.runSessionId] ?? suggestion.runSessionId
    })),
    ...(parsed.tidyUp
      ? {
          tidyUp: {
            ...parsed.tidyUp,
            runs: remapRuns(parsed.tidyUp.runs)
          }
        }
      : {})
  }
}
