import * as z from 'zod'
import type { BotRowStatus } from '../../../../src/shared/bots/bot-row-status'
import {
  LOCAL_EXECUTION_HOST_ID,
  canonicalExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { phoneBotSchema } from '../../bots/host-bots-operations'
import type { HomeBotRow } from '../../home/bots/home-bot-row-views'
import { persistMirrored } from '../../storage/mirrored-storage-keys'
import type { BackSwitcherBotSource } from './back-switcher-sections'

export const BACK_SWITCHER_BOTS_SNAPSHOT_KEY = 'orca:backSwitcherBotsSnapshot'

// Leave headroom below PAGE_STORAGE_MAX_VALUE_CHARS (16 KB) so the mirrored init entry never drops.
const MAX_SNAPSHOT_CHARS = 14_500

type SerializedBackSwitcherBot = {
  id: string
  name: string
  folder: string
  folderWorkspaceId: string
  avatar: string | null
  avatarColor?: string
  avatarOutfit?: string
  paused: boolean
  agent: string
  updatedAt: number
  pairedHostId: string
  executionHost: ExecutionHostId
  hostLabel?: string
  status?: BotRowStatus | null
  needsYouCount: number
}

const snapshotBotRecord = z.looseObject({
  id: z.string(),
  name: z.string(),
  folderWorkspaceId: z.string(),
  pairedHostId: z.string()
})
const snapshotBotStatus = z.enum(['working', 'permission', 'active', 'inactive'])

let lastPublishedSnapshot: string | null = null

function rowToSerialized(
  row: Extract<HomeBotRow, { kind: 'bot' }>,
  includeInlineAvatar: boolean
): SerializedBackSwitcherBot {
  const { bot } = row
  const avatar =
    includeInlineAvatar || !bot.avatar || !bot.avatar.startsWith('data:') ? bot.avatar : null
  return {
    id: bot.id,
    name: bot.name,
    folder: bot.folder,
    folderWorkspaceId: bot.folderWorkspaceId,
    avatar,
    ...(bot.avatarColor ? { avatarColor: bot.avatarColor } : {}),
    ...(bot.avatarOutfit ? { avatarOutfit: bot.avatarOutfit } : {}),
    paused: Boolean(bot.paused),
    agent: bot.agent,
    updatedAt: row.activityAt || bot.updatedAt || 0,
    pairedHostId: row.pairedHostId,
    executionHost: row.executionHost,
    ...(row.hostLabel ? { hostLabel: row.hostLabel } : {}),
    ...(row.dot ? { status: row.dot } : {}),
    needsYouCount: row.needsYou
  }
}

export function serializeBackSwitcherBotsSnapshot(rows: readonly HomeBotRow[]): string | null {
  const botRows = rows.filter(
    (row): row is Extract<HomeBotRow, { kind: 'bot' }> => row.kind === 'bot'
  )
  if (botRows.length === 0) {
    return null
  }
  const full = JSON.stringify(botRows.map((row) => rowToSerialized(row, true)))
  if (full.length <= MAX_SNAPSHOT_CHARS) {
    return full
  }
  const compact = JSON.stringify(botRows.map((row) => rowToSerialized(row, false)))
  if (compact.length <= MAX_SNAPSHOT_CHARS) {
    return compact
  }
  // Keep as many bots as fit within the mirrored storage ceiling (already sorted by urgency/recency).
  const kept: SerializedBackSwitcherBot[] = []
  let size = 2
  for (const row of botRows) {
    const entry = rowToSerialized(row, false)
    const encoded = JSON.stringify(entry)
    if (size + encoded.length + 1 > MAX_SNAPSHOT_CHARS) {
      break
    }
    kept.push(entry)
    size += encoded.length + 1
  }
  return kept.length > 0 ? JSON.stringify(kept) : null
}

export function publishBackSwitcherBotsSnapshot(
  rows: readonly HomeBotRow[],
  options?: { allowEmpty?: boolean }
): void {
  const serialized = serializeBackSwitcherBotsSnapshot(rows) ?? (options?.allowEmpty ? '[]' : null)
  if (!serialized || serialized === lastPublishedSnapshot) {
    return
  }
  lastPublishedSnapshot = serialized
  void persistMirrored(BACK_SWITCHER_BOTS_SNAPSHOT_KEY, serialized).catch(() => {
    if (lastPublishedSnapshot === serialized) {
      lastPublishedSnapshot = null
    }
  })
}

export function parseBackSwitcherBotsSnapshot(raw: string | null): BackSwitcherBotSource[] {
  if (!raw) {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) {
    return []
  }
  const sources: BackSwitcherBotSource[] = []
  for (const item of parsed) {
    const result = snapshotBotRecord.safeParse(item)
    if (!result.success) {
      continue
    }
    const rec = result.data
    const executionHost =
      typeof rec.executionHost === 'string'
        ? canonicalExecutionHostId(rec.executionHost)
        : LOCAL_EXECUTION_HOST_ID
    if (executionHost === null) {
      continue
    }
    const bot = phoneBotSchema.safeParse({
      id: rec.id,
      name: rec.name,
      folder: typeof rec.folder === 'string' ? rec.folder : rec.id,
      folderWorkspaceId: rec.folderWorkspaceId,
      avatar: typeof rec.avatar === 'string' ? rec.avatar : null,
      avatarColor: typeof rec.avatarColor === 'string' ? rec.avatarColor : undefined,
      avatarOutfit: typeof rec.avatarOutfit === 'string' ? rec.avatarOutfit : undefined,
      paused: rec.paused === true,
      agent: typeof rec.agent === 'string' ? rec.agent : 'claude',
      notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
      members: [],
      slack: null,
      createdAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : 0,
      updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : 0
    })
    if (!bot.success) {
      continue
    }
    sources.push({
      bot: bot.data,
      place: { pairedHostId: rec.pairedHostId, executionHost },
      ...(typeof rec.hostLabel === 'string' && rec.hostLabel.length > 0
        ? { hostLabel: rec.hostLabel }
        : {}),
      status: snapshotBotStatus.safeParse(rec.status).data ?? null,
      needsYouCount: typeof rec.needsYouCount === 'number' ? rec.needsYouCount : 0
    })
  }
  return sources
}
