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
import {
  isEntryOpenInProbe,
  probeOpenFilesUnderRoot,
  type BotTempOpenFileProbe,
  type OpenFilesProbeResult
} from './bot-temp-open-files'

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
  /** Override for open-file probing in deterministic unit tests; defaults to OS-native async probe. */
  openFileProbe?: BotTempOpenFileProbe
}

type CleanupContext = {
  options: BotTempCleanupOptions
  platform: NodeJS.Platform
  fsOps: BotTempCleanupFsOps
  openFileProbe: BotTempOpenFileProbe
  now: () => number
  skipped: BotTempCleanupSkippedItem[]
}

function createLazyRootProbe(
  rootDir: string,
  platform: NodeJS.Platform,
  openFileProbe: BotTempOpenFileProbe
): () => Promise<OpenFilesProbeResult> {
  let cached: Promise<OpenFilesProbeResult> | null = null
  return () => (cached ??= openFileProbe(rootDir, platform))
}

async function inspectEntryForOperation(
  entryPath: string,
  location: 'home' | 'temp',
  name: string,
  ctx: CleanupContext
): Promise<{ stat: Stats; sizeBytes: number; effectiveMtimeMs: number } | null> {
  let st: Stats
  try {
    st = await ctx.fsOps.lstat(entryPath)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    if (isInUseError(error)) {
      ctx.skipped.push({ name, path: entryPath, location, reason: 'in_use' })
      return null
    }
    throw error
  }
  if (st.isSymbolicLink()) {
    ctx.skipped.push({ name, path: entryPath, location, reason: 'symlink' })
    return null
  }
  if (!st.isDirectory()) {
    return { stat: st, sizeBytes: st.size, effectiveMtimeMs: st.mtimeMs }
  }
  const inspected = await inspectDirectoryTree(entryPath, st.mtimeMs, ctx.platform, ctx.fsOps)
  if (inspected.status !== 'ok') {
    ctx.skipped.push({ name, path: entryPath, location, reason: inspected.status })
    return null
  }
  return { stat: st, sizeBytes: inspected.sizeBytes, effectiveMtimeMs: inspected.maxMtimeMs }
}

async function planHomeMoves(ctx: CleanupContext): Promise<BotTempCleanupMoveItem[]> {
  const names = await readDirectoryNamesSafe(ctx.options.homeDir, ctx.fsOps)
  if (!names) {
    return []
  }
  const getOpenProbe = createLazyRootProbe(ctx.options.homeDir, ctx.platform, ctx.openFileProbe)
  const toMove: BotTempCleanupMoveItem[] = []
  const reservedKeys = new Set<string>()
  for (let i = 0; i < names.length; i += 1) {
    if (i > 0 && i % YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    const name = names[i]
    const entryPath = join(ctx.options.homeDir, name)
    if (isGitMarkerName(name, ctx.platform)) {
      ctx.skipped.push({ name, path: entryPath, location: 'home', reason: 'git_worktree' })
      continue
    }
    if (isBotHomeKeepEntry(name, ctx.platform)) {
      ctx.skipped.push({ name, path: entryPath, location: 'home', reason: 'home_keep' })
      continue
    }
    if (isBotHomePinnedEntry(name, ctx.options.pinnedHomeFiles, ctx.platform)) {
      ctx.skipped.push({ name, path: entryPath, location: 'home', reason: 'pinned' })
      continue
    }
    const inspected = await inspectEntryForOperation(entryPath, 'home', name, ctx)
    if (!inspected) {
      continue
    }
    if (isEntryOpenInProbe(name, await getOpenProbe(), ctx.platform)) {
      ctx.skipped.push({ name, path: entryPath, location: 'home', reason: 'in_use' })
      continue
    }
    const destinationPath = await pickUniqueDestination(
      ctx.options.tempDir,
      name,
      inspected.stat.isDirectory(),
      reservedKeys,
      ctx.platform,
      ctx.fsOps
    )
    toMove.push({
      name,
      sourcePath: entryPath,
      destinationPath,
      kind: entryKindOf(inspected.stat),
      sizeBytes: inspected.sizeBytes,
      mtimeMs: inspected.effectiveMtimeMs
    })
  }
  return toMove
}

async function planTempDeletes(
  ctx: CleanupContext,
  retentionDays: number,
  runNow: number
): Promise<BotTempCleanupDeleteItem[]> {
  const names = await readDirectoryNamesSafe(ctx.options.tempDir, ctx.fsOps)
  if (!names) {
    return []
  }
  const getOpenProbe = createLazyRootProbe(ctx.options.tempDir, ctx.platform, ctx.openFileProbe)
  const cutoffMs = retentionDays * DAY_MS
  const toDelete: BotTempCleanupDeleteItem[] = []
  for (let i = 0; i < names.length; i += 1) {
    if (i > 0 && i % YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    const name = names[i]
    const entryPath = join(ctx.options.tempDir, name)
    if (isGitMarkerName(name, ctx.platform)) {
      ctx.skipped.push({ name, path: entryPath, location: 'temp', reason: 'git_worktree' })
      continue
    }
    const inspected = await inspectEntryForOperation(entryPath, 'temp', name, ctx)
    if (!inspected) {
      continue
    }
    if (runNow - inspected.effectiveMtimeMs < cutoffMs) {
      ctx.skipped.push({ name, path: entryPath, location: 'temp', reason: 'within_retention' })
      continue
    }
    if (isEntryOpenInProbe(name, await getOpenProbe(), ctx.platform)) {
      ctx.skipped.push({ name, path: entryPath, location: 'temp', reason: 'in_use' })
      continue
    }
    toDelete.push({
      name,
      path: entryPath,
      kind: entryKindOf(inspected.stat),
      sizeBytes: inspected.sizeBytes,
      mtimeMs: inspected.effectiveMtimeMs
    })
  }
  return toDelete
}

async function executeHomeMoves(
  ctx: CleanupContext,
  toMoveToTemp: readonly BotTempCleanupMoveItem[]
): Promise<BotTempCleanupMoveItem[]> {
  if (toMoveToTemp.length === 0) {
    return []
  }
  const openProbe = await ctx.openFileProbe(ctx.options.homeDir, ctx.platform)
  const reservedAfterPlan = new Set<string>()
  const movedToTemp: BotTempCleanupMoveItem[] = []
  for (const item of toMoveToTemp) {
    if (isEntryOpenInProbe(item.name, openProbe, ctx.platform)) {
      ctx.skipped.push({
        name: item.name,
        path: item.sourcePath,
        location: 'home',
        reason: 'in_use'
      })
      continue
    }
    const inspected = await inspectEntryForOperation(item.sourcePath, 'home', item.name, ctx)
    if (!inspected) {
      continue
    }
    const destinationPath = (await pathExists(item.destinationPath, ctx.fsOps))
      ? await pickUniqueDestination(
          ctx.options.tempDir,
          item.name,
          inspected.stat.isDirectory(),
          reservedAfterPlan,
          ctx.platform,
          ctx.fsOps
        )
      : item.destinationPath
    const moveTimeMs = ctx.now()
    try {
      await moveEntrySafely(
        item.sourcePath,
        destinationPath,
        entryKindOf(inspected.stat),
        inspected.sizeBytes,
        ctx.options.tempDir,
        moveTimeMs,
        ctx.fsOps
      )
      movedToTemp.push({ ...item, destinationPath, mtimeMs: moveTimeMs })
    } catch (error) {
      if (isInUseError(error)) {
        ctx.skipped.push({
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
  return movedToTemp
}

async function executeTempDeletes(
  ctx: CleanupContext,
  toDeleteFromTemp: readonly BotTempCleanupDeleteItem[],
  retentionDays: number | null
): Promise<BotTempCleanupDeleteItem[]> {
  if (toDeleteFromTemp.length === 0) {
    return []
  }
  const openProbe = await ctx.openFileProbe(ctx.options.tempDir, ctx.platform)
  const cutoffMs = retentionDays !== null ? retentionDays * DAY_MS : null
  const deletedFromTemp: BotTempCleanupDeleteItem[] = []
  for (const item of toDeleteFromTemp) {
    if (isEntryOpenInProbe(item.name, openProbe, ctx.platform)) {
      ctx.skipped.push({ name: item.name, path: item.path, location: 'temp', reason: 'in_use' })
      continue
    }
    const inspected = await inspectEntryForOperation(item.path, 'temp', item.name, ctx)
    if (!inspected) {
      continue
    }
    if (cutoffMs !== null && ctx.now() - inspected.effectiveMtimeMs < cutoffMs) {
      ctx.skipped.push({
        name: item.name,
        path: item.path,
        location: 'temp',
        reason: 'within_retention'
      })
      continue
    }
    try {
      await ctx.fsOps.rm(item.path, { recursive: true, force: true })
      deletedFromTemp.push(item)
    } catch (error) {
      if (isInUseError(error)) {
        ctx.skipped.push({ name: item.name, path: item.path, location: 'temp', reason: 'in_use' })
        continue
      }
      throw error
    }
  }
  return deletedFromTemp
}

/** Plans and optionally executes safe home-to-temp moves and expired temp-folder clean-up. */
export async function runBotTempCleanup(
  options: BotTempCleanupOptions
): Promise<BotTempCleanupResult> {
  const platform = options.platform ?? process.platform
  assertDisjointDirectories(options.homeDir, options.tempDir, platform)
  const now = options.now ?? Date.now
  const runNow = now()
  const retentionDays =
    typeof options.retentionDays === 'number' && options.retentionDays >= 1
      ? Math.floor(options.retentionDays)
      : null
  const moveHomeClutter = options.moveHomeClutter === true
  const cleanExpiredTemp = options.cleanExpiredTemp !== false

  const ctx: CleanupContext = {
    options,
    platform,
    fsOps: { ...DEFAULT_BOT_TEMP_CLEANUP_FS_OPS, ...options.fsOps },
    openFileProbe: options.openFileProbe ?? probeOpenFilesUnderRoot,
    now,
    skipped: []
  }

  const toMoveToTemp = moveHomeClutter ? await planHomeMoves(ctx) : []
  const toDeleteFromTemp =
    cleanExpiredTemp && retentionDays !== null
      ? await planTempDeletes(ctx, retentionDays, runNow)
      : []

  if (options.dryRun) {
    return {
      botId: options.botId,
      homeDir: options.homeDir,
      tempDir: options.tempDir,
      dryRun: true,
      retentionDays,
      toMoveToTemp,
      toDeleteFromTemp,
      movedToTemp: [],
      deletedFromTemp: [],
      skipped: ctx.skipped
    }
  }

  const movedToTemp = await executeHomeMoves(ctx, toMoveToTemp)
  const deletedFromTemp = await executeTempDeletes(ctx, toDeleteFromTemp, retentionDays)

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
    skipped: ctx.skipped
  }
}
