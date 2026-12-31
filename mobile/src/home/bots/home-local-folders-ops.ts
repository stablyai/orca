import {
  MAX_LOCAL_FOLDER_KEYS_TOTAL,
  MAX_LOCAL_FOLDERS,
  buildRowLookups,
  extractMemberId,
  matchRowsForKey,
  normalizeConfigObject,
  normalizeFolderHexColor,
  readIconName,
  type HomeLocalFoldersConfig,
  type FolderMatchPreview,
  type LocalBotFolder,
  type ParsedBotFoldersImport
} from './home-local-folders'

export type LocalFolderMutationError =
  | 'empty_name'
  | 'not_found'
  | 'too_many_folders'
  | 'too_many_keys'

export type LocalFolderMutationResult =
  | { readonly ok: true; readonly config: HomeLocalFoldersConfig }
  | {
      readonly ok: false
      readonly errorCode: LocalFolderMutationError
      readonly config: HomeLocalFoldersConfig
    }
import type { HomeBotRow } from './home-bot-row-views'

function generateLocalFolderId(config: HomeLocalFoldersConfig): string {
  const existing = new Set(config.folders.map((f) => f.id))
  const stamp = Date.now().toString(36)
  let seq = config.folders.length + 1
  let candidate = `f-${stamp}-${seq}`
  while (existing.has(candidate)) {
    seq += 1
    candidate = `f-${stamp}-${seq}`
  }
  return candidate
}

function stripClaimedMembers(
  folders: readonly LocalBotFolder[],
  keepFolderId: string,
  claimedIds: ReadonlySet<string>
): LocalBotFolder[] {
  if (claimedIds.size === 0) {
    return [...folders]
  }
  return folders.map((folder) => {
    if (folder.id === keepFolderId) {
      return folder
    }
    const filtered = folder.keys.filter((key) => !claimedIds.has(extractMemberId(key) ?? key))
    return filtered.length === folder.keys.length ? folder : { ...folder, keys: filtered }
  })
}

function dedupeKeys(keys: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of keys) {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.length > 256) {
      continue
    }
    const id = extractMemberId(trimmed) ?? trimmed
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    out.push(trimmed)
  }
  return out
}

function countTotalKeys(folders: readonly LocalBotFolder[]): number {
  let total = 0
  for (const folder of folders) {
    total += folder.keys.length
  }
  return total
}

export function createLocalFolder(
  config: HomeLocalFoldersConfig,
  input: {
    name: string
    icon?: string
    color?: string
    keys?: readonly string[]
  }
): LocalFolderMutationResult {
  const name = Array.from(input.name.trim().slice(0, 200)).slice(0, 100).join('')
  if (!name) {
    return { ok: false, errorCode: 'empty_name', config }
  }
  if (config.folders.length >= MAX_LOCAL_FOLDERS) {
    return { ok: false, errorCode: 'too_many_folders', config }
  }
  const id = generateLocalFolderId(config)
  const keys = dedupeKeys(input.keys ?? [])
  const claimedIds = new Set(keys.map((key) => extractMemberId(key) ?? key))
  const color = normalizeFolderHexColor(input.color)
  const icon = readIconName(input.icon)

  const newFolder: LocalBotFolder = {
    id,
    name,
    folded: false,
    keys,
    ...(icon ? { icon } : {}),
    ...(color ? { color } : {})
  }
  const cleaned = stripClaimedMembers(config.folders, id, claimedIds)
  const nextFolders = [...cleaned, newFolder]
  if (countTotalKeys(nextFolders) > MAX_LOCAL_FOLDER_KEYS_TOTAL) {
    return { ok: false, errorCode: 'too_many_keys', config }
  }
  return { ok: true, config: { folders: nextFolders } }
}

export function updateLocalFolder(
  config: HomeLocalFoldersConfig,
  folderId: string,
  patch: {
    name?: string
    icon?: string
    color?: string
    folded?: boolean
    keys?: readonly string[]
  }
): LocalFolderMutationResult {
  const index = config.folders.findIndex((f) => f.id === folderId)
  if (index === -1) {
    return { ok: false, errorCode: 'not_found', config }
  }
  const prev = config.folders[index]
  const nextName =
    patch.name !== undefined
      ? Array.from(patch.name.trim().slice(0, 200)).slice(0, 100).join('') || prev.name
      : prev.name
  const nextIcon = patch.icon !== undefined ? readIconName(patch.icon) : prev.icon
  const nextColor = patch.color !== undefined ? normalizeFolderHexColor(patch.color) : prev.color
  const nextKeys = patch.keys !== undefined ? dedupeKeys(patch.keys) : prev.keys
  const updated: LocalBotFolder = {
    id: prev.id,
    name: nextName,
    folded: patch.folded ?? prev.folded,
    keys: nextKeys,
    ...(nextIcon ? { icon: nextIcon } : {}),
    ...(nextColor ? { color: nextColor } : {})
  }
  const nextFolders = config.folders.map((folder) => (folder.id === folderId ? updated : folder))
  if (patch.keys === undefined) {
    return { ok: true, config: { folders: nextFolders } }
  }
  const claimedIds = new Set(nextKeys.map((key) => extractMemberId(key) ?? key))
  const finalFolders = stripClaimedMembers(nextFolders, folderId, claimedIds)
  if (countTotalKeys(finalFolders) > MAX_LOCAL_FOLDER_KEYS_TOTAL) {
    return { ok: false, errorCode: 'too_many_keys', config }
  }
  return { ok: true, config: { folders: finalFolders } }
}

export function deleteLocalFolder(
  config: HomeLocalFoldersConfig,
  folderId: string
): HomeLocalFoldersConfig {
  const next = config.folders.filter((f) => f.id !== folderId)
  return next.length === config.folders.length ? config : { folders: next }
}

export function moveLocalFolder(
  config: HomeLocalFoldersConfig,
  folderId: string,
  direction: 'up' | 'down'
): HomeLocalFoldersConfig {
  const index = config.folders.findIndex((f) => f.id === folderId)
  if (index === -1) {
    return config
  }
  const target = direction === 'up' ? index - 1 : index + 1
  if (target < 0 || target >= config.folders.length) {
    return config
  }
  const next = [...config.folders]
  const temp = next[index]
  next[index] = next[target]
  next[target] = temp
  return { folders: next }
}

export function parseBotFoldersJson(
  rawText: string,
  rows: readonly HomeBotRow[]
): ParsedBotFoldersImport {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return { ok: false, errorCode: 'empty' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
    // Support DevTools `localStorage.getItem(...)` values pasted with surrounding quotes.
    if (typeof parsed === 'string') {
      parsed = JSON.parse(parsed)
    }
  } catch {
    return {
      ok: false,
      errorCode: 'invalid_json'
    }
  }

  const config = normalizeConfigObject(parsed)
  if (!config) {
    return {
      ok: false,
      errorCode: 'missing_folders'
    }
  }
  if (config.folders.length === 0) {
    return { ok: false, errorCode: 'no_valid_folders' }
  }

  const lookups = buildRowLookups(rows)
  const claimedRowKeys = new Set<string>()
  let totalKeys = 0
  let matchedCount = 0
  let matchedFolders = 0
  const unmatchedKeys: string[] = []
  const folderMatches: FolderMatchPreview[] = []

  for (const folder of config.folders) {
    let folderMatched = 0
    for (const key of folder.keys) {
      totalKeys += 1
      const hits = matchRowsForKey(key, lookups, claimedRowKeys)
      if (hits.length > 0) {
        matchedCount += 1
        folderMatched += 1
      } else {
        unmatchedKeys.push(key)
      }
    }
    if (folderMatched > 0) {
      matchedFolders += 1
    }
    folderMatches.push({
      id: folder.id,
      name: folder.name,
      totalKeys: folder.keys.length,
      matchedCount: folderMatched
    })
  }

  return {
    ok: true,
    config,
    stats: {
      totalFolders: config.folders.length,
      matchedFolders,
      totalKeys,
      matchedCount,
      unmatchedKeys,
      folderMatches
    }
  }
}

export function exportLocalFoldersJson(config: HomeLocalFoldersConfig): string {
  return JSON.stringify(
    {
      folders: config.folders.map((folder) => ({
        id: folder.id,
        name: folder.name,
        ...(folder.icon ? { icon: folder.icon } : {}),
        ...(folder.color ? { color: folder.color } : {}),
        folded: folder.folded,
        keys: [...folder.keys]
      }))
    },
    null,
    2
  )
}
