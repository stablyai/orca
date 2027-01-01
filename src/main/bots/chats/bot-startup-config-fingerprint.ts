// Async, bounded, symlink-safe startup-config fingerprinting for bot folders (Codex rules & Copilot hooks/skills).
import { createHash, type Hash } from 'node:crypto'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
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

async function hashFileEntry(
  ctx: WalkContext,
  label: string,
  realPath: string,
  size: number,
  mtimeMs: number
): Promise<StepStatus> {
  if (ctx.entries >= MAX_ENTRIES) {
    ctx.truncated = true
    return 'ok'
  }
  ctx.entries += 1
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

async function walkDirectory(
  ctx: WalkContext,
  dirPath: string,
  relPrefix: string,
  depth: number,
  extension?: string
): Promise<StepStatus> {
  if (depth > MAX_DEPTH || ctx.entries >= MAX_ENTRIES) {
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
  const dirKey = normCase(resolved.realPath)
  if (ctx.visitedDirs.has(dirKey)) {
    return 'ok'
  }
  ctx.visitedDirs.add(dirKey)
  let names: string[]
  try {
    names = await readdir(resolved.realPath)
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'ok' : 'io-error'
  }
  names.sort(compareCodeUnits)
  for (const name of names) {
    if (ctx.entries >= MAX_ENTRIES) {
      ctx.truncated = true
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
      const sub = await walkDirectory(ctx, child.realPath, childRel, depth + 1, extension)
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
  fingerprint: string
}

/** Per-session launch fingerprint tracker; lazily baselines reattached children on first check. */
export function createSessionStartupConfigTracker(maxEntries = 2_000) {
  const launched = new BoundedMap<string, LaunchedStartupConfig>({ maxEntries })

  const recordLaunch = async (sessionId: string, provider: string, home: string): Promise<void> => {
    if (!hasStartupConfigFingerprint(provider)) {
      launched.delete(sessionId)
      return
    }
    const fingerprint = await fingerprintBotStartupConfig(provider, home).catch(() => null)
    if (fingerprint === null) {
      launched.delete(sessionId)
      return
    }
    launched.set(sessionId, { home, provider, fingerprint })
  }

  const changed = async (
    sessionId: string,
    fallback?: { provider: string; home: string }
  ): Promise<boolean> => {
    const entry = launched.get(sessionId)
    if (!entry) {
      if (fallback && hasStartupConfigFingerprint(fallback.provider)) {
        await recordLaunch(sessionId, fallback.provider, fallback.home)
      }
      return false
    }
    const current = await fingerprintBotStartupConfig(entry.provider, entry.home).catch(() => null)
    return current !== null && current !== entry.fingerprint
  }

  return {
    recordLaunch,
    changed,
    forget: (sessionId: string): void => {
      launched.delete(sessionId)
    }
  }
}
