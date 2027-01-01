// Async, bounded, symlink-safe startup-config fingerprinting for bot folders (Codex rules & Copilot hooks/skills).
import { createHash, type Hash } from 'node:crypto'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { BoundedMap } from '#shared/collections/bounded-map'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { compareCodeUnits } from '#shared/text/compare-code-units'

const MAX_DEPTH = 6
const MAX_ENTRIES = 512
const MAX_FILE_BYTES = 256 * 1024
const MAX_TOTAL_BYTES = 2 * 1024 * 1024

type StartupConfigSpec = {
  files: readonly string[]
  dirs: readonly { path: string; extension?: string }[]
}

const PROVIDER_SPECS: Readonly<Record<string, StartupConfigSpec>> = {
  codex: {
    files: ['AGENTS.override.md'],
    dirs: [{ path: join('.codex', 'rules'), extension: '.rules' }]
  },
  copilot: {
    files: [
      'AGENTS.override.md',
      join('.github', 'copilot-instructions.md'),
      join('.copilot', 'copilot-instructions.md')
    ],
    dirs: [
      { path: join('.github', 'hooks') },
      { path: join('.github', 'skills') },
      { path: join('.github', 'instructions') },
      { path: join('.copilot', 'hooks') },
      { path: join('.copilot', 'skills') },
      { path: 'skills' },
      { path: join('.agents', 'skills') },
      { path: join('.claude', 'skills') }
    ]
  }
}

type WalkContext = {
  realRoot: string
  hash: Hash
  entries: number
  bytesRead: number
  truncated: boolean
  visitedDirs: Set<string>
}

type StepStatus = 'ok' | 'io-error'

function normCase(filePath: string): string {
  return process.platform === 'win32' ? filePath.toLowerCase() : filePath
}

function isWithinRoot(realRoot: string, targetPath: string): boolean {
  const rel = relative(normCase(realRoot), normCase(targetPath))
  if (rel === '') {
    return true
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function posixRel(relPath: string): string {
  return sep === '/' ? relPath : relPath.split(sep).join('/')
}

async function resolveContainedPath(
  realRoot: string,
  candidatePath: string
): Promise<
  { kind: 'file' | 'dir'; realPath: string; size: number; mtimeMs: number } | 'skip' | 'io-error'
> {
  let stats
  try {
    stats = await lstat(candidatePath)
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'skip' : 'io-error'
  }
  let targetPath = candidatePath
  let targetStats = stats
  if (stats.isSymbolicLink()) {
    try {
      targetPath = await realpath(candidatePath)
    } catch (error) {
      return isDefinitiveAbsence(error) ? 'skip' : 'io-error'
    }
    if (!isWithinRoot(realRoot, targetPath)) {
      return 'skip'
    }
    try {
      targetStats = await lstat(targetPath)
    } catch (error) {
      return isDefinitiveAbsence(error) ? 'skip' : 'io-error'
    }
  } else {
    try {
      targetPath = await realpath(candidatePath)
    } catch (error) {
      return isDefinitiveAbsence(error) ? 'skip' : 'io-error'
    }
    if (!isWithinRoot(realRoot, targetPath)) {
      return 'skip'
    }
  }
  if (targetStats.isDirectory()) {
    return { kind: 'dir', realPath: targetPath, size: 0, mtimeMs: targetStats.mtimeMs }
  }
  if (targetStats.isFile()) {
    return {
      kind: 'file',
      realPath: targetPath,
      size: targetStats.size,
      mtimeMs: targetStats.mtimeMs
    }
  }
  return 'skip'
}

function consumeEntry(ctx: WalkContext): boolean {
  if (ctx.entries >= MAX_ENTRIES) {
    ctx.truncated = true
    return false
  }
  ctx.entries += 1
  return true
}

async function hashFileEntry(
  ctx: WalkContext,
  label: string,
  realPath: string,
  size: number,
  mtimeMs: number
): Promise<StepStatus> {
  const remaining = MAX_TOTAL_BYTES - ctx.bytesRead
  const toRead = Math.max(0, Math.min(size, MAX_FILE_BYTES, remaining))
  const truncatedFile = toRead < size
  if (truncatedFile) {
    ctx.truncated = true
  }
  ctx.hash.update(`F\0${label}\0${size}\0`)
  if (toRead === 0) {
    if (truncatedFile) {
      ctx.hash.update(`M\0${mtimeMs}\0`)
    }
    return 'ok'
  }
  let handle
  try {
    handle = await open(realPath, 'r')
    const buffer = Buffer.allocUnsafe(toRead)
    let offset = 0
    while (offset < toRead) {
      const { bytesRead } = await handle.read(buffer, offset, toRead - offset, offset)
      if (bytesRead === 0) {
        break
      }
      offset += bytesRead
    }
    ctx.bytesRead += offset
    ctx.hash.update(buffer.subarray(0, offset))
    if (truncatedFile) {
      ctx.hash.update(`\0M\0${mtimeMs}\0`)
    }
    return 'ok'
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'ok' : 'io-error'
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function readBoundedDirNames(
  ctx: WalkContext,
  dirPath: string
): Promise<string[] | 'skip' | 'io-error'> {
  const budget = MAX_ENTRIES - ctx.entries
  if (budget <= 0) {
    ctx.truncated = true
    return []
  }
  let dir
  try {
    dir = await opendir(dirPath)
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'skip' : 'io-error'
  }
  const names: string[] = []
  try {
    while (true) {
      const entry = await dir.read()
      if (!entry) {
        break
      }
      if (names.length >= budget) {
        ctx.truncated = true
        break
      }
      names.push(entry.name)
    }
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'skip' : 'io-error'
  } finally {
    await dir.close().catch(() => {})
  }
  names.sort(compareCodeUnits)
  return names
}

async function walkDirectory(
  ctx: WalkContext,
  dirPath: string,
  relPrefix: string,
  depth: number,
  extension?: string,
  alreadyCounted = false
): Promise<StepStatus> {
  if (depth > MAX_DEPTH) {
    ctx.truncated = true
    return 'ok'
  }
  const resolved = await resolveContainedPath(ctx.realRoot, dirPath)
  if (resolved === 'io-error') {
    return 'io-error'
  }
  if (resolved === 'skip' || resolved.kind !== 'dir') {
    return 'ok'
  }
  if (!alreadyCounted && !consumeEntry(ctx)) {
    return 'ok'
  }
  // Record logical alias -> canonical target mappings before deduplicating repeated directory walks.
  const targetRel = posixRel(relative(ctx.realRoot, resolved.realPath))
  const dirKey = `${normCase(resolved.realPath)}\0${extension ?? ''}`
  if (targetRel !== relPrefix) {
    ctx.hash.update(`D\0${relPrefix}\0${targetRel}\0`)
  }
  if (ctx.visitedDirs.has(dirKey)) {
    return 'ok'
  }
  ctx.visitedDirs.add(dirKey)
  if (ctx.entries >= MAX_ENTRIES) {
    ctx.truncated = true
    return 'ok'
  }
  const names = await readBoundedDirNames(ctx, resolved.realPath)
  if (names === 'io-error') {
    return 'io-error'
  }
  if (names === 'skip') {
    return 'ok'
  }
  for (const name of names) {
    if (!consumeEntry(ctx)) {
      return 'ok'
    }
    const childPath = join(resolved.realPath, name)
    const childRel = `${relPrefix}/${name}`
    const child = await resolveContainedPath(ctx.realRoot, childPath)
    if (child === 'io-error') {
      return 'io-error'
    }
    if (child === 'skip') {
      continue
    }
    if (child.kind === 'dir') {
      const sub = await walkDirectory(ctx, child.realPath, childRel, depth + 1, extension, true)
      if (sub === 'io-error') {
        return 'io-error'
      }
      continue
    }
    if (extension && !name.endsWith(extension)) {
      continue
    }
    const status = await hashFileEntry(ctx, childRel, child.realPath, child.size, child.mtimeMs)
    if (status === 'io-error') {
      return 'io-error'
    }
  }
  return 'ok'
}

/** True for providers that read bot-folder rules, hooks or skills only at child launch. */
function hasStartupConfigFingerprint(provider: string): boolean {
  return Object.hasOwn(PROVIDER_SPECS, provider)
}

/** Async SHA-256 fingerprint of startup-only bot folder config; null when untracked or unreadable. */
export async function fingerprintBotStartupConfig(
  provider: string,
  botHome: string
): Promise<string | null> {
  const spec = PROVIDER_SPECS[provider]
  if (!spec) {
    return null
  }
  const hash = createHash('sha256')
  hash.update(`v1\0${provider}\0`)
  let realRoot: string
  try {
    realRoot = await realpath(botHome)
  } catch (error) {
    return isDefinitiveAbsence(error) ? hash.digest('hex') : null
  }
  const ctx: WalkContext = {
    realRoot,
    hash,
    entries: 0,
    bytesRead: 0,
    truncated: false,
    visitedDirs: new Set()
  }
  for (const relFile of spec.files) {
    const resolved = await resolveContainedPath(realRoot, join(realRoot, relFile))
    if (resolved === 'io-error') {
      return null
    }
    if (resolved !== 'skip' && resolved.kind === 'file') {
      if (!consumeEntry(ctx)) {
        break
      }
      const status = await hashFileEntry(
        ctx,
        posixRel(relFile),
        resolved.realPath,
        resolved.size,
        resolved.mtimeMs
      )
      if (status === 'io-error') {
        return null
      }
    }
  }
  for (const dir of spec.dirs) {
    const status = await walkDirectory(
      ctx,
      join(realRoot, dir.path),
      posixRel(dir.path),
      0,
      dir.extension
    )
    if (status === 'io-error') {
      return null
    }
  }
  if (ctx.truncated) {
    hash.update('T\0')
  }
  return hash.digest('hex')
}

type LaunchedStartupConfig = {
  home: string
  provider: string
  /** Null when a genuine fresh launch hit a transient I/O error; prevents crash-loop retirement. */
  fingerprint: string | null
}

/** Per-child launch fingerprint tracker; reattached kept children without a trusted baseline retire when idle. */
export function createSessionStartupConfigTracker(maxEntries = 2_000) {
  const pending = new BoundedMap<string, LaunchedStartupConfig>({ maxEntries })
  const bySession = new BoundedMap<string, LaunchedStartupConfig>({ maxEntries })
  const byChild = new WeakMap<object, LaunchedStartupConfig>()

  const capture = async (provider: string, home: string): Promise<LaunchedStartupConfig | null> => {
    if (!hasStartupConfigFingerprint(provider)) {
      return null
    }
    const fingerprint = await fingerprintBotStartupConfig(provider, home).catch(() => null)
    return { home, provider, fingerprint }
  }

  const capturePendingLaunch = async (
    sessionId: string,
    provider: string,
    home: string
  ): Promise<void> => {
    const entry = await capture(provider, home)
    if (!entry) {
      pending.delete(sessionId)
      return
    }
    pending.set(sessionId, entry)
  }

  const discardPendingLaunch = (sessionId: string): void => {
    pending.delete(sessionId)
  }

  const bindChildLaunch = async (
    sessionId: string,
    child: object,
    fallback?: { provider: string; home: string }
  ): Promise<void> => {
    const captured = pending.get(sessionId)
    pending.delete(sessionId)
    const entry = captured ?? (fallback ? await capture(fallback.provider, fallback.home) : null)
    if (!entry) {
      return
    }
    byChild.set(child, entry)
    bySession.set(sessionId, entry)
  }

  const recordLaunch = async (
    sessionId: string,
    provider: string,
    home: string,
    child?: object
  ): Promise<void> => {
    const entry = await capture(provider, home)
    if (!entry) {
      pending.delete(sessionId)
      bySession.delete(sessionId)
      return
    }
    bySession.set(sessionId, entry)
    if (child) {
      byChild.set(child, entry)
    }
  }

  const changed = async (
    sessionId: string,
    fallback?: { provider: string; home: string },
    child?: object
  ): Promise<boolean> => {
    const entry = child ? byChild.get(child) : bySession.get(sessionId)
    if (!entry) {
      // A kept/reattached child for a tracked provider has no trusted baseline: retire when idle.
      return Boolean(fallback && hasStartupConfigFingerprint(fallback.provider))
    }
    if (entry.fingerprint === null) {
      return false
    }
    const current = await fingerprintBotStartupConfig(entry.provider, entry.home).catch(() => null)
    return current !== null && current !== entry.fingerprint
  }

  return {
    capturePendingLaunch,
    discardPendingLaunch,
    bindChildLaunch,
    recordLaunch,
    changed,
    forget: (sessionId: string): void => {
      pending.delete(sessionId)
      bySession.delete(sessionId)
    }
  }
}
