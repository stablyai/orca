// Resolve only exact known shims with verified targets; otherwise preserve cmd.exe fallback.
import { readFileSync, statSync, type Stats } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import { parseWindowsCmdShim, type ParsedWindowsCmdShim } from './windows-cmd-shim-parser'

export { parseWindowsCmdShim, type ParsedWindowsCmdShim }

const DISABLE_FLAG = 'ORCA_DISABLE_CMD_SHIM_RESOLUTION'

// Bound reads of unrecognized or malformed shim files.
const MAX_SHIM_BYTES = 64 * 1024

// Extensionless and batch targets need cmd PATHEXT lookup, so cannot bypass cmd.exe.
const DIRECT_TARGET_EXTENSIONS = ['.exe', '.com']

type ParseCacheEntry = {
  mtimeMs: number
  size: number
  parsed: ParsedWindowsCmdShim | null
}

// mtime and size invalidate parsed bodies after package upgrades.
const parseCache = new Map<string, ParseCacheEntry>()
const PARSE_CACHE_LIMIT = 256

// Cache interpreter lookup to avoid a synchronous PATH walk on every spawn.
const nodeCache = new Map<string, string | null>()
const pendingNodeProbes = new Map<string, Promise<string | null>>()
const NODE_CACHE_LIMIT = 256

function statFile(path: string): Stats | null {
  try {
    const stats = statSync(path)
    return stats.isFile() ? stats : null
  } catch {
    return null
  }
}

async function statFileAsync(path: string): Promise<Stats | null> {
  try {
    const stats = await stat(path)
    return stats.isFile() ? stats : null
  } catch {
    return null
  }
}

function storeParsedShim(
  program: string,
  stats: Stats,
  parsed: ParsedWindowsCmdShim | null
): ParsedWindowsCmdShim | null {
  if (parseCache.size >= PARSE_CACHE_LIMIT) {
    parseCache.clear()
  }
  parseCache.set(program, { mtimeMs: stats.mtimeMs, size: stats.size, parsed })
  return parsed
}

function readParsedShim(program: string): ParsedWindowsCmdShim | null {
  // A synchronous stat can block on network shares; interpreter probes run only for recognized shims.
  const stats = statFile(program)
  if (!stats || stats.size > MAX_SHIM_BYTES) {
    return null
  }
  const cached = parseCache.get(program)
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return cached.parsed
  }
  let contents: string
  try {
    contents = readFileSync(program, 'utf8')
  } catch {
    return null
  }
  return storeParsedShim(program, stats, parseWindowsCmdShim(contents))
}

async function readParsedShimAsync(program: string): Promise<ParsedWindowsCmdShim | null> {
  const stats = await statFileAsync(program)
  if (!stats || stats.size > MAX_SHIM_BYTES) {
    return null
  }
  const cached = parseCache.get(program)
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return cached.parsed
  }
  let contents: string
  try {
    contents = await readFile(program, 'utf8')
  } catch {
    return null
  }
  return storeParsedShim(program, stats, parseWindowsCmdShim(contents))
}

/** Win32 resolves environment names case-insensitively, picking the ASCII-first alias. */
function firstEnvKey(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const lower = name.toLowerCase()
  let winner: string | undefined
  for (const key of Object.keys(env)) {
    if (
      key.toLowerCase() === lower &&
      env[key] !== undefined &&
      (winner === undefined || key < winner)
    ) {
      winner = key
    }
  }
  return winner
}

// Preserve cmd PATHEXT order: node.com outranks node.exe.
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC'

function shimNodeLookupInputs(directory: string, env: NodeJS.ProcessEnv) {
  const pathKey = firstEnvKey(env, 'PATH')
  const pathValue = (pathKey ? env[pathKey] : undefined) ?? ''
  const pathExtKey = firstEnvKey(env, 'PATHEXT')
  const pathExtValue = (pathExtKey ? env[pathExtKey] : undefined) || DEFAULT_PATHEXT
  return { pathValue, pathExtValue, key: `${directory}\n${pathValue}\n${pathExtValue}` }
}

function parsePathextExtensions(pathExtValue: string): string[] {
  return pathExtValue
    .split(';')
    .map((extension) => extension.trim().toLowerCase())
    .filter((extension) => extension.startsWith('.'))
}

function absoluteWindowsPathEntries(pathValue: string): string[] {
  const entries: string[] = []
  for (const entry of pathValue.split(';')) {
    const trimmed = entry.trim().replace(/^"(.*)"$/, '$1')
    // Relative PATH entries depend on the child cwd, which is unknown here.
    if (trimmed && win32.isAbsolute(trimmed)) {
      entries.push(trimmed)
    }
  }
  return entries
}

function storeNodeCache(key: string, resolved: string | null): string | null {
  if (nodeCache.size >= NODE_CACHE_LIMIT) {
    nodeCache.clear()
  }
  nodeCache.set(key, resolved)
  return resolved
}

/** Prefer sibling node.exe, then cmd PATH/PATHEXT order; deliberately exclude cwd lookup. */
function resolveShimNode(directory: string, env: NodeJS.ProcessEnv): string | null {
  const { pathValue, pathExtValue, key } = shimNodeLookupInputs(directory, env)
  const cached = nodeCache.get(key)
  // Revalidate cached paths after uninstall; cached null safely retains the cmd.exe fallback.
  if (cached !== undefined && (cached === null || statFile(cached))) {
    return cached
  }
  return storeNodeCache(key, probeShimNode(directory, pathValue, pathExtValue))
}

async function resolveShimNodeAsync(
  directory: string,
  env: NodeJS.ProcessEnv
): Promise<string | null> {
  const { pathValue, pathExtValue, key } = shimNodeLookupInputs(directory, env)
  const pending = pendingNodeProbes.get(key)
  if (pending) {
    return pending
  }
  const cached = nodeCache.get(key)
  // Revalidate cached paths after uninstall; cached null safely retains the cmd.exe fallback.
  if (cached !== undefined && (cached === null || (await statFileAsync(cached)))) {
    return cached
  }
  const existing = pendingNodeProbes.get(key)
  if (existing) {
    return existing
  }
  const probe = probeShimNodeAsync(directory, pathValue, pathExtValue)
    .then((resolved) => storeNodeCache(key, resolved))
    .finally(() => {
      if (pendingNodeProbes.get(key) === probe) {
        pendingNodeProbes.delete(key)
      }
    })
  pendingNodeProbes.set(key, probe)
  return probe
}

function probeShimNode(directory: string, pathValue: string, pathExtValue: string): string | null {
  const sibling = win32.join(directory, 'node.exe')
  if (statFile(sibling)) {
    return sibling
  }
  const extensions = parsePathextExtensions(pathExtValue)
  for (const entry of absoluteWindowsPathEntries(pathValue)) {
    // Stop at any PATHEXT winner; skipping node.com for a later node.exe would run the wrong binary.
    for (const extension of extensions) {
      const candidate = win32.join(entry, `node${extension}`)
      if (!statFile(candidate)) {
        continue
      }
      return extension === '.exe' ? candidate : null
    }
  }
  return null
}

async function probeShimNodeAsync(
  directory: string,
  pathValue: string,
  pathExtValue: string
): Promise<string | null> {
  const sibling = win32.join(directory, 'node.exe')
  if (await statFileAsync(sibling)) {
    return sibling
  }
  const extensions = parsePathextExtensions(pathExtValue)
  for (const entry of absoluteWindowsPathEntries(pathValue)) {
    // Stop at any PATHEXT winner; skipping node.com for a later node.exe would run the wrong binary.
    for (const extension of extensions) {
      const candidate = win32.join(entry, `node${extension}`)
      if (!(await statFileAsync(candidate))) {
        continue
      }
      return extension === '.exe' ? candidate : null
    }
  }
  return null
}

function withNodePath(env: NodeJS.ProcessEnv, prefix: string): NodeJS.ProcessEnv {
  const key = firstEnvKey(env, 'NODE_PATH') ?? 'NODE_PATH'
  const existing = env[key]
  // `IF NOT DEFINED` is false for an empty value too — cmd has no empty variables.
  return { ...env, [key]: existing ? `${prefix};${existing}` : prefix }
}

function isShimResolutionDisabled(env: NodeJS.ProcessEnv): boolean {
  const disableKey = firstEnvKey(env, DISABLE_FLAG)
  return Boolean(disableKey && env[disableKey])
}

function hasDirectTargetExtension(target: string): boolean {
  const lower = target.toLowerCase()
  return DIRECT_TARGET_EXTENSIONS.some((extension) => lower.endsWith(extension))
}

export type WindowsCmdShimResolution = {
  program: string
  prefixArgs: readonly string[]
  /** Set only when the shim itself mutates the environment (pnpm's NODE_PATH). */
  env?: NodeJS.ProcessEnv
}

/** Pass the actual child environment for PATH lookup and NODE_PATH prepending; null keeps cmd.exe. */
export function resolveWindowsCmdShim(
  program: string,
  env: NodeJS.ProcessEnv
): WindowsCmdShimResolution | null {
  if (isShimResolutionDisabled(env) || !win32.isAbsolute(program)) {
    return null
  }
  const parsed = readParsedShim(program)
  if (!parsed) {
    return null
  }
  const directory = win32.dirname(program)

  if (parsed.kind === 'direct') {
    const target = win32.resolve(directory, parsed.target)
    if (!hasDirectTargetExtension(target)) {
      return null
    }
    return statFile(target) ? { program: target, prefixArgs: [] } : null
  }

  const script = win32.resolve(directory, parsed.script)
  if (!statFile(script)) {
    return null
  }
  const node = resolveShimNode(directory, env)
  if (!node) {
    return null
  }
  return {
    program: node,
    prefixArgs: [script],
    ...(parsed.nodePathPrefix ? { env: withNodePath(env, parsed.nodePathPrefix) } : {})
  }
}

/** Async counterpart to resolveWindowsCmdShim, keeping shim reads and PATH probes off the event loop. */
export async function resolveWindowsCmdShimAsync(
  program: string,
  env: NodeJS.ProcessEnv
): Promise<WindowsCmdShimResolution | null> {
  if (isShimResolutionDisabled(env) || !win32.isAbsolute(program)) {
    return null
  }
  const parsed = await readParsedShimAsync(program)
  if (!parsed) {
    return null
  }
  const directory = win32.dirname(program)

  if (parsed.kind === 'direct') {
    const target = win32.resolve(directory, parsed.target)
    if (!hasDirectTargetExtension(target)) {
      return null
    }
    return (await statFileAsync(target)) ? { program: target, prefixArgs: [] } : null
  }

  const script = win32.resolve(directory, parsed.script)
  if (!(await statFileAsync(script))) {
    return null
  }
  const node = await resolveShimNodeAsync(directory, env)
  if (!node) {
    return null
  }
  return {
    program: node,
    prefixArgs: [script],
    ...(parsed.nodePathPrefix ? { env: withNodePath(env, parsed.nodePathPrefix) } : {})
  }
}
