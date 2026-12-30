// Async-only safe home-file tidying and expired temp clean-up with dry-run preview and strict safety limits.
import type { Stats } from 'node:fs'
import { join } from 'node:path'
import {
  isBotHomeKeepEntry,
  isBotHomePinnedEntry,
  type BotTempCleanupDeleteItem,
  type BotTempCleanupMoveItem,
  type BotTempCleanupResult,
  type BotTempCleanupSkippedItem
} from '#shared/bots/temp-files/bot-temp-files'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  assertDisjointDirectories,
  DEFAULT_BOT_TEMP_CLEANUP_FS_OPS,
  entryKindOf,
  inspectDirectoryTree,
  isGitMarkerName,
  isInUseError,
  moveEntrySafely,
  pathExists,
  pickUniqueDestination,
  readDirectoryNamesSafe,
  type BotTempCleanupFsOps
} from './bot-temp-cleanup-fs'

const DAY_MS = 24 * 60 * 60 * 1000
const YIELD_EVERY = 64

type BotTempCleanupOptions = {
  botId: string
  homeDir: string
  tempDir: string
  retentionDays?: number | null
  pinnedHomeFiles?: readonly string[]
  /** When true, inspects only and never creates, moves, renames, or deletes any file. */
  dryRun: boolean
  /** Move non-home, unpinned entries from homeDir into tempDir (explicit owner action only). */
  moveHomeClutter?: boolean
  /** Delete entries in tempDir older than retentionDays. */
  cleanExpiredTemp?: boolean
  now?: () => number
  platform?: NodeJS.Platform
  /** Targeted fs overrides for deterministic error-path testing; defaults to node:fs/promises. */
  fsOps?: Partial<BotTempCleanupFsOps>
}

async function planHomeMoves(
  options: BotTempCleanupOptions,
  platform: NodeJS.Platform,
  fsOps: BotTempCleanupFsOps,
  skipped: BotTempCleanupSkippedItem[]
): Promise<BotTempCleanupMoveItem[]> {
  const names = await readDirectoryNamesSafe(options.homeDir, fsOps)
  if (!names) {
    return []
  }
  const toMove: BotTempCleanupMoveItem[] = []
  const reservedKeys = new Set<string>()
  for (let i = 0; i < names.length; i += 1) {
    if (i > 0 && i % YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    const name = names[i]
    const entryPath = join(options.homeDir, name)
    if (isGitMarkerName(name, platform)) {
      skipped.push({ name, path: entryPath, location: 'home', reason: 'git_worktree' })
      continue
    }
    if (isBotHomeKeepEntry(name, platform)) {
      skipped.push({ name, path: entryPath, location: 'home', reason: 'home_keep' })
      continue
    }
    if (isBotHomePinnedEntry(name, options.pinnedHomeFiles, platform)) {
      skipped.push({ name, path: entryPath, location: 'home', reason: 'pinned' })
      continue
    }
    let st: Stats
    try {
      st = await fsOps.lstat(entryPath)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        continue
      }
      if (isInUseError(error)) {
        skipped.push({ name, path: entryPath, location: 'home', reason: 'in_use' })
        continue
      }
      throw error
    }
    if (st.isSymbolicLink()) {
      skipped.push({ name, path: entryPath, location: 'home', reason: 'symlink' })
      continue
    }
    let sizeBytes = st.size
    let effectiveMtimeMs = st.mtimeMs
    if (st.isDirectory()) {
      const inspected = await inspectDirectoryTree(entryPath, st.mtimeMs, platform, fsOps)
      if (inspected.status !== 'ok') {
        skipped.push({ name, path: entryPath, location: 'home', reason: inspected.status })
        continue
      }
      sizeBytes = inspected.sizeBytes
      effectiveMtimeMs = inspected.maxMtimeMs
    }
    const destinationPath = await pickUniqueDestination(
      options.tempDir,
      name,
      st.isDirectory(),
      reservedKeys,
      platform,
      fsOps
    )
    toMove.push({
      name,
      sourcePath: entryPath,
      destinationPath,
      kind: entryKindOf(st),
      sizeBytes,
      mtimeMs: effectiveMtimeMs
    })
  }
  return toMove
}

async function planTempDeletes(
  options: BotTempCleanupOptions,
  retentionDays: number,
  runNow: number,
  platform: NodeJS.Platform,
  fsOps: BotTempCleanupFsOps,
  skipped: BotTempCleanupSkippedItem[]
): Promise<BotTempCleanupDeleteItem[]> {
  const names = await readDirectoryNamesSafe(options.tempDir, fsOps)
  if (!names) {
    return []
  }
  const cutoffMs = retentionDays * DAY_MS
  const toDelete: BotTempCleanupDeleteItem[] = []
  for (let i = 0; i < names.length; i += 1) {
    if (i > 0 && i % YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    const name = names[i]
    const entryPath = join(options.tempDir, name)
    if (isGitMarkerName(name, platform)) {
      skipped.push({ name, path: entryPath, location: 'temp', reason: 'git_worktree' })
      continue
    }
    let st: Stats
    try {
      st = await fsOps.lstat(entryPath)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        continue
      }
      if (isInUseError(error)) {
        skipped.push({ name, path: entryPath, location: 'temp', reason: 'in_use' })
        continue
      }
      throw error
    }
    if (st.isSymbolicLink()) {
      skipped.push({ name, path: entryPath, location: 'temp', reason: 'symlink' })
      continue
    }
    let sizeBytes = st.size
    let effectiveMtimeMs = st.mtimeMs
    if (st.isDirectory()) {
      const inspected = await inspectDirectoryTree(entryPath, st.mtimeMs, platform, fsOps)
      if (inspected.status !== 'ok') {
        skipped.push({ name, path: entryPath, location: 'temp', reason: inspected.status })
        continue
      }
      sizeBytes = inspected.sizeBytes
      effectiveMtimeMs = inspected.maxMtimeMs
    }
    if (runNow - effectiveMtimeMs < cutoffMs) {
      skipped.push({ name, path: entryPath, location: 'temp', reason: 'within_retention' })
      continue
    }
    toDelete.push({
      name,
      path: entryPath,
      kind: entryKindOf(st),
      sizeBytes,
      mtimeMs: effectiveMtimeMs
    })
  }
  return toDelete
}

/** Plans and optionally executes safe home-to-temp moves and expired temp-folder clean-up. */
export async function runBotTempCleanup(
  options: BotTempCleanupOptions
): Promise<BotTempCleanupResult> {
  const platform = options.platform ?? process.platform
  assertDisjointDirectories(options.homeDir, options.tempDir, platform)
  const fsOps: BotTempCleanupFsOps = { ...DEFAULT_BOT_TEMP_CLEANUP_FS_OPS, ...options.fsOps }
  const now = options.now ?? Date.now
  const runNow = now()
  const retentionDays =
    typeof options.retentionDays === 'number' && options.retentionDays >= 1
      ? Math.floor(options.retentionDays)
      : null
  const moveHomeClutter = options.moveHomeClutter === true
  const cleanExpiredTemp = options.cleanExpiredTemp !== false

  const skipped: BotTempCleanupSkippedItem[] = []
  const toMoveToTemp = moveHomeClutter ? await planHomeMoves(options, platform, fsOps, skipped) : []
  const toDeleteFromTemp =
    cleanExpiredTemp && retentionDays !== null
      ? await planTempDeletes(options, retentionDays, runNow, platform, fsOps, skipped)
      : []

  const movedToTemp: BotTempCleanupMoveItem[] = []
  const deletedFromTemp: BotTempCleanupDeleteItem[] = []

  if (options.dryRun) {
    return {
      botId: options.botId,
      homeDir: options.homeDir,
      tempDir: options.tempDir,
      dryRun: true,
      retentionDays,
      toMoveToTemp,
      toDeleteFromTemp,
      movedToTemp,
      deletedFromTemp,
      skipped
    }
  }

  const reservedAfterPlan = new Set<string>()
  for (const item of toMoveToTemp) {
    let currentStat: Stats
    try {
      currentStat = await fsOps.lstat(item.sourcePath)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        continue
      }
      if (isInUseError(error)) {
        skipped.push({
          name: item.name,
          path: item.sourcePath,
          location: 'home',
          reason: 'in_use'
        })
        continue
      }
      throw error
    }
    if (currentStat.isSymbolicLink()) {
      skipped.push({
        name: item.name,
        path: item.sourcePath,
        location: 'home',
        reason: 'symlink'
      })
      continue
    }
    const destinationPath = (await pathExists(item.destinationPath, fsOps))
      ? await pickUniqueDestination(
          options.tempDir,
          item.name,
          currentStat.isDirectory(),
          reservedAfterPlan,
          platform,
          fsOps
        )
      : item.destinationPath
    try {
      await moveEntrySafely(
        item.sourcePath,
        destinationPath,
        item.kind,
        currentStat.size,
        options.tempDir,
        fsOps
      )
      movedToTemp.push({ ...item, destinationPath })
    } catch (error) {
      if (isInUseError(error)) {
        skipped.push({
          name: item.name,
          path: item.sourcePath,
          location: 'home',
          reason: 'in_use'
        })
        continue
      }
      throw error
    }
  }

  const cutoffMs = retentionDays !== null ? retentionDays * DAY_MS : null
  for (const item of toDeleteFromTemp) {
    let currentStat: Stats
    try {
      currentStat = await fsOps.lstat(item.path)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        continue
      }
      if (isInUseError(error)) {
        skipped.push({ name: item.name, path: item.path, location: 'temp', reason: 'in_use' })
        continue
      }
      throw error
    }
    if (currentStat.isSymbolicLink()) {
      skipped.push({ name: item.name, path: item.path, location: 'temp', reason: 'symlink' })
      continue
    }
    if (cutoffMs !== null && now() - currentStat.mtimeMs < cutoffMs) {
      skipped.push({ name: item.name, path: item.path, location: 'temp', reason: 'in_use' })
      continue
    }
    try {
      await fsOps.rm(item.path, { recursive: true, force: true })
      deletedFromTemp.push(item)
    } catch (error) {
      if (isInUseError(error)) {
        skipped.push({ name: item.name, path: item.path, location: 'temp', reason: 'in_use' })
        continue
      }
      throw error
    }
  }

  return {
    botId: options.botId,
    homeDir: options.homeDir,
    tempDir: options.tempDir,
    dryRun: false,
    retentionDays,
    toMoveToTemp,
    toDeleteFromTemp,
    movedToTemp,
    deletedFromTemp,
    skipped
  }
}
