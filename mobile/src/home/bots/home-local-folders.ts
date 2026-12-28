import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import { REPO_COLORS } from '../../../../src/shared/repository/appearance/repo-badge-color'
import type { HomeBotFolder, HomeBotFolderSource } from './home-bot-folders'
import type { HomeBotRow } from './home-bot-row-views'
import { orderedHomeBotFolders } from './home-bot-buckets'

export const HOME_LOCAL_FOLDERS_KEY = 'orca:homeLocalFolders:v1'

export const LOCAL_FOLDER_PRESET_ICONS = [
  'Layers',
  'Rocket',
  'Flame',
  'Star',
  'Briefcase',
  'TrendingUp',
  'Brain',
  'Code',
  'Terminal',
  'Bot',
  'Megaphone',
  'Chart',
  'Wallet',
  'Shield',
  'Sparkles',
  'Globe'
] as const

export const LOCAL_FOLDER_PRESET_COLORS: readonly string[] = REPO_COLORS

export type LocalBotFolder = {
  readonly id: string
  readonly name: string
  readonly icon?: string
  readonly color?: string
  readonly folded: boolean
  readonly keys: readonly string[]
}

export type HomeLocalFoldersConfig = {
  readonly folders: readonly LocalBotFolder[]
}

export const EMPTY_LOCAL_FOLDERS_CONFIG: HomeLocalFoldersConfig = {
  folders: []
}

export type FolderMatchPreview = {
  readonly id: string
  readonly name: string
  readonly totalKeys: number
  readonly matchedCount: number
}

export type ParsedBotFoldersImport =
  | {
      readonly ok: true
      readonly config: HomeLocalFoldersConfig
      readonly stats: {
        readonly totalFolders: number
        readonly matchedFolders: number
        readonly totalKeys: number
        readonly matchedCount: number
        readonly unmatchedKeys: readonly string[]
        readonly folderMatches: readonly FolderMatchPreview[]
      }
    }
  | {
      readonly ok: false
      readonly errorCode: 'empty' | 'invalid_json' | 'missing_folders' | 'no_valid_folders'
    }

export const MAX_LOCAL_FOLDERS = 100
export const MAX_LOCAL_FOLDER_KEYS_TOTAL = 2000
const HEX_COLOR_PATTERN = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

export function normalizeFolderHexColor(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const match = value.trim().match(HEX_COLOR_PATTERN)
  if (!match) {
    return undefined
  }
  const rawHex = match[1].toLowerCase()
  const hex =
    rawHex.length === 3
      ? rawHex
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : rawHex
  return `#${hex}`
}

export function readIconName(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().slice(0, 40)
    return trimmed.length > 0 ? trimmed : undefined
  }
  if (raw && typeof raw === 'object' && 'type' in raw) {
    const record = raw as Record<string, unknown>
    if (record.type === 'lucide' && typeof record.name === 'string') {
      const trimmed = record.name.trim().slice(0, 40)
      return trimmed.length > 0 ? trimmed : undefined
    }
  }
  return undefined
}

/**
 * Extract the trailing bot/group identifier from any known key shape:
 * `runtime:<envId>/<botId>`, `<hostId>\nbot:<botId>`, `<hostId>\ngroup:<groupId>`,
 * `<hostId>\n<botId>`, `local/<botId>`, or bare `<botId>`.
 */
export function extractMemberId(rawKey: string): string | null {
  const trimmed = rawKey.trim()
  if (!trimmed) {
    return null
  }
  const nlIndex = trimmed.lastIndexOf('\n')
  let tail = nlIndex !== -1 ? trimmed.slice(nlIndex + 1) : trimmed
  if (nlIndex === -1) {
    const slashIndex = tail.lastIndexOf('/')
    if (slashIndex !== -1) {
      tail = tail.slice(slashIndex + 1)
    }
  }
  tail = tail.trim()
  if (tail.startsWith('bot:')) {
    tail = tail.slice(4)
  } else if (tail.startsWith('group:')) {
    tail = tail.slice(6)
  }
  tail = tail.trim()
  return tail.length > 0 ? tail : null
}

export function rowMemberId(row: HomeBotRow): string {
  if (row.kind === 'bot') {
    return row.bot.id
  }
  if (row.kind === 'group') {
    return row.group.id
  }
  return row.key
}

function normalizeFolderEntry(
  raw: unknown,
  seenIds: Set<string>,
  claimedMemberIds: Set<string>,
  totalKeysRef: { count: number }
): LocalBotFolder | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const record = raw as Record<string, unknown>
  const rawName = typeof record.name === 'string' ? record.name.trim() : ''
  if (!rawName) {
    return null
  }
  const name = Array.from(rawName.slice(0, 200)).slice(0, 100).join('')
  const rawId =
    typeof record.id === 'string' && record.id.trim().length > 0
      ? record.id.trim().slice(0, 256)
      : ''
  let suffix = seenIds.size + 1
  let id = rawId || `local-${suffix++}`
  while (seenIds.has(id)) {
    id = `${rawId || 'local'}-${suffix++}`
  }
  seenIds.add(id)

  const icon = readIconName(record.icon)
  const color = normalizeFolderHexColor(record.color)
  const folded = record.folded === true

  const keys: string[] = []
  if (Array.isArray(record.keys)) {
    for (const item of record.keys) {
      if (totalKeysRef.count >= MAX_LOCAL_FOLDER_KEYS_TOTAL) {
        break
      }
      if (typeof item !== 'string') {
        continue
      }
      const key = item.trim()
      if (!key || key.length > 256) {
        continue
      }
      const dedupeKey = extractMemberId(key) ?? key
      if (claimedMemberIds.has(dedupeKey)) {
        continue
      }
      claimedMemberIds.add(dedupeKey)
      totalKeysRef.count += 1
      keys.push(key)
    }
  }

  return {
    id,
    name,
    folded,
    keys,
    ...(icon ? { icon } : {}),
    ...(color ? { color } : {})
  }
}

export function normalizeConfigObject(parsed: unknown): HomeLocalFoldersConfig | null {
  let rawFolders: unknown = null
  if (Array.isArray(parsed)) {
    rawFolders = parsed
  } else if (parsed && typeof parsed === 'object' && 'folders' in parsed) {
    const candidate = (parsed as Record<string, unknown>).folders
    if (Array.isArray(candidate)) {
      rawFolders = candidate
    }
  }
  if (!Array.isArray(rawFolders)) {
    return null
  }
  const seenIds = new Set<string>()
  const claimedMemberIds = new Set<string>()
  const totalKeysRef = { count: 0 }
  const folders: LocalBotFolder[] = []
  for (const item of rawFolders) {
    if (folders.length >= MAX_LOCAL_FOLDERS) {
      break
    }
    const normalized = normalizeFolderEntry(item, seenIds, claimedMemberIds, totalKeysRef)
    if (normalized) {
      folders.push(normalized)
    }
  }
  return { folders }
}

export function decodeHomeLocalFolders(raw: string | null): HomeLocalFoldersConfig {
  if (!raw) {
    return EMPTY_LOCAL_FOLDERS_CONFIG
  }
  try {
    let parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'string') {
      parsed = JSON.parse(parsed)
    }
    return normalizeConfigObject(parsed) ?? EMPTY_LOCAL_FOLDERS_CONFIG
  } catch {
    return EMPTY_LOCAL_FOLDERS_CONFIG
  }
}

export function buildRowLookups(rows: readonly HomeBotRow[]) {
  const rowByExactKey = new Map<string, HomeBotRow>()
  const rowsByMemberId = new Map<string, HomeBotRow[]>()
  for (const row of rows) {
    rowByExactKey.set(row.key, row)
    const id = rowMemberId(row)
    const bucket = rowsByMemberId.get(id)
    if (bucket) {
      bucket.push(row)
    } else {
      rowsByMemberId.set(id, [row])
    }
  }
  return { rowByExactKey, rowsByMemberId }
}

export function matchRowsForKey(
  rawKey: string,
  lookups: ReturnType<typeof buildRowLookups>,
  claimedRowKeys: Set<string>
): HomeBotRow[] {
  const exact = lookups.rowByExactKey.get(rawKey)
  if (exact) {
    if (claimedRowKeys.has(exact.key)) {
      return []
    }
    claimedRowKeys.add(exact.key)
    return [exact]
  }
  const memberId = extractMemberId(rawKey)
  if (!memberId) {
    return []
  }
  const candidates = lookups.rowsByMemberId.get(memberId)
  if (!candidates || candidates.length === 0) {
    return []
  }
  const matched: HomeBotRow[] = []
  for (const row of candidates) {
    if (!claimedRowKeys.has(row.key)) {
      claimedRowKeys.add(row.key)
      matched.push(row)
    }
  }
  return matched
}

export function buildLocalHomeBotFolders(
  config: HomeLocalFoldersConfig,
  rows: readonly HomeBotRow[]
): HomeBotFolder[] {
  if (config.folders.length === 0 || rows.length === 0) {
    return []
  }
  const lookups = buildRowLookups(rows)
  const claimedRowKeys = new Set<string>()
  const out: HomeBotFolder[] = []

  for (const folder of config.folders) {
    const matchedKeys: string[] = []
    for (const rawKey of folder.keys) {
      const matched = matchRowsForKey(rawKey, lookups, claimedRowKeys)
      for (const row of matched) {
        matchedKeys.push(row.key)
      }
    }
    if (matchedKeys.length === 0) {
      continue
    }
    out.push({
      id: `local/${folder.id}`,
      name: folder.name,
      folded: folder.folded,
      keys: matchedKeys,
      hostLabel: '',
      pinKey: `local\nfolder:${folder.id}`,
      ...(folder.icon ? { icon: { type: 'lucide', name: folder.icon } } : {}),
      ...(folder.color ? { color: folder.color } : {})
    })
  }
  return out
}

export function resolveEffectiveBotFolders(params: {
  localConfig: HomeLocalFoldersConfig
  folderSource: HomeBotFolderSource
}): { source: 'local' | 'server'; folders: HomeBotFolder[] } {
  const { localConfig, folderSource } = params
  if (localConfig.folders.length > 0) {
    return {
      source: 'local',
      folders: buildLocalHomeBotFolders(localConfig, folderSource.rows)
    }
  }
  return {
    source: 'server',
    folders: orderedHomeBotFolders(folderSource)
  }
}

export function findFolderOwningMember(
  config: HomeLocalFoldersConfig,
  memberId: string,
  excludeFolderId?: string
): LocalBotFolder | null {
  const target = extractMemberId(memberId) ?? memberId.trim()
  if (!target) {
    return null
  }
  for (const folder of config.folders) {
    if (excludeFolderId && folder.id === excludeFolderId) {
      continue
    }
    if (folder.keys.some((key) => (extractMemberId(key) ?? key) === target)) {
      return folder
    }
  }
  return null
}

export function countFolderMatches(
  folder: LocalBotFolder,
  rows: readonly HomeBotRow[]
): { matched: number; total: number } {
  if (folder.keys.length === 0 || rows.length === 0) {
    return { matched: 0, total: folder.keys.length }
  }
  const lookups = buildRowLookups(rows)
  const claimed = new Set<string>()
  let matched = 0
  for (const key of folder.keys) {
    const hit = matchRowsForKey(key, lookups, claimed)
    if (hit.length > 0) {
      matched += 1
    }
  }
  return { matched, total: folder.keys.length }
}

let current: HomeLocalFoldersConfig = EMPTY_LOCAL_FOLDERS_CONFIG
// null until storage has been read; a failed boot read is never taken for "no folders".
let saved: HomeLocalFoldersConfig | null = null
let revision = 0
let writeChain: Promise<void> = Promise.resolve()
const listeners = createListenerSet()

function publish(next: HomeLocalFoldersConfig): void {
  current = next
  listeners.notify()
}

async function persistFolders(next: HomeLocalFoldersConfig): Promise<void> {
  await (next.folders.length === 0
    ? AsyncStorage.removeItem(HOME_LOCAL_FOLDERS_KEY)
    : AsyncStorage.setItem(HOME_LOCAL_FOLDERS_KEY, JSON.stringify(next)))
}

/** Takes the boot batch's read; undefined when it failed, which the first write retries from storage. */
export function seedHomeLocalFolders(read: Promise<string | null | undefined>): void {
  void read.then(
    (raw) => {
      if (saved === null && raw !== undefined) {
        saved = decodeHomeLocalFolders(raw)
        if (revision === 0) {
          publish(saved)
        }
      }
    },
    () => {}
  )
}

/** Applies a mutation over what storage holds, retrying a failed boot read before writing. */
export function editHomeLocalFolders(
  edit: (prev: HomeLocalFoldersConfig) => HomeLocalFoldersConfig | null,
  onFailure?: () => void
): Promise<boolean> {
  const optimistic = edit(current)
  if (optimistic === null) {
    return Promise.resolve(false)
  }
  const change = ++revision
  publish(optimistic)
  const write = writeChain.then(async () => {
    try {
      if (saved === null) {
        saved = decodeHomeLocalFolders(await AsyncStorage.getItem(HOME_LOCAL_FOLDERS_KEY))
      }
      const next = edit(saved)
      if (next === null) {
        if (change === revision) {
          publish(saved)
          onFailure?.()
        }
        return false
      }
      await persistFolders(next)
      saved = next
      if (change === revision) {
        publish(saved)
      }
      return true
    } catch {
      if (change === revision) {
        publish(saved ?? EMPTY_LOCAL_FOLDERS_CONFIG)
        onFailure?.()
      }
      return false
    }
  })
  writeChain = write.then(() => undefined)
  return write
}

export function saveHomeLocalFolders(
  next: HomeLocalFoldersConfig,
  onFailure?: () => void
): Promise<boolean> {
  const change = ++revision
  publish(next)
  const write = writeChain.then(async () => {
    try {
      if (saved === null) {
        saved = decodeHomeLocalFolders(await AsyncStorage.getItem(HOME_LOCAL_FOLDERS_KEY))
        // Do not overwrite unhydrated folders that already existed on disk.
        if (saved.folders.length > 0) {
          if (change === revision) {
            publish(saved)
            onFailure?.()
          }
          return false
        }
      }
      await persistFolders(next)
      saved = next
      return true
    } catch {
      if (change === revision) {
        publish(saved ?? EMPTY_LOCAL_FOLDERS_CONFIG)
        onFailure?.()
      }
      return false
    }
  })
  writeChain = write.then(() => undefined)
  return write
}

export function setHomeLocalFolders(next: HomeLocalFoldersConfig, onFailure?: () => void): void {
  void saveHomeLocalFolders(next, onFailure)
}

export function clearHomeLocalFolders(onFailure?: () => void): void {
  setHomeLocalFolders(EMPTY_LOCAL_FOLDERS_CONFIG, onFailure)
}

const readCurrent = (): HomeLocalFoldersConfig => current

export function useHomeLocalFolders(): HomeLocalFoldersConfig {
  return useSyncExternalStore(listeners.subscribe, readCurrent, readCurrent)
}
