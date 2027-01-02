import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { BoundedMap } from '#shared/collections/bounded-map'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { agentModelCatalogScriptEntry } from './agent-model-catalog-script-entry'
import {
  fileIdentity,
  resolveCommandPaths,
  stableStamp,
  type CommandStampInput,
  type FileIdentity
} from './agent-command-paths'

// Config files are small; anything larger keeps the cheaper file-identity stamp.
export const MAX_HASHED_CONFIG_BYTES = 1024 * 1024
const MAX_WRAPPER_BYTES = 16384
const PACKAGE_SUBDIRS = new Set(['bundle', 'dist', 'bin', 'lib', 'cli', 'build', 'out'])
const CATALOG_ENV =
  /^(OPENAI|CODEX|ANTHROPIC|CLAUDE|OPENCODE|PI|GROK|XAI|GEMINI|GOOGLE|AWS|AZURE|ANTIGRAVITY|AGY|GOOSE|KIMI|KILO|MIMOCODE)_|_(API_KEY|AUTH_TOKEN|ACCESS_TOKEN|BASE_URL|ENDPOINT)$/i

const wrapperTargetCache = new BoundedMap<string, string | null>({ maxEntries: 64 })

/** Returns `undefined` on open/read failure, `null` when empty, oversized, or binary. */
async function readSmallTextFile(
  path: string,
  maxBytes: number
): Promise<string | null | undefined> {
  const opened = await openLocalRegularFile(path).catch(() => null)
  if (!opened) {
    return undefined
  }
  try {
    if (opened.stats.size === 0 || opened.stats.size > maxBytes) {
      return null
    }
    const bytes = await readLocalFileBounded(opened.handle, maxBytes, opened.stats.size)
    // Skip binary executables (ELF, Mach-O, PE) before decoding as UTF-8.
    if (bytes.includes(0)) {
      return null
    }
    return bytes.toString('utf8')
  } catch {
    return undefined
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

function tokenizeSimpleShellLine(line: string): string[] {
  const part = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|([^\s"']+)/g
  return [...line.matchAll(/(?:"[^"\\]*(?:\\.[^"\\]*)*"|'[^']*'|[^\s"'])+/g)].map((m) =>
    [...m[0].matchAll(part)].map((s) => s[1] ?? s[2] ?? s[3] ?? '').join('')
  )
}

function expandWrapperBaseDir(token: string, wrapperDir: string): string | null {
  const fromCmd = /^(?:%~dp0|%dp0%)[\\/]?/i.test(token)
  const expanded = fromCmd
    ? join(wrapperDir, token.replace(/^(?:%~dp0|%dp0%)[\\/]?/i, '').replace(/\\/g, '/'))
    : token.replace(
        /^(?:\$basedir(?:_abs|_win)?|\$\{basedir(?:_abs|_win)?\})(?=[\\/])/i,
        wrapperDir
      )
  if (/[`$%]/.test(expanded)) {
    return null
  }
  return isAbsolute(expanded) ? resolve(expanded) : null
}

function parseWrapperTarget(text: string, wrapperPath: string): string | null {
  const wrapperDir = dirname(wrapperPath)
  if (text.startsWith('#!')) {
    const lines = text.split(/\r?\n/)
    for (let index = lines.length - 1; index >= 1; index -= 1) {
      const trimmed = lines[index]!.trim()
      if (!trimmed || trimmed.startsWith('#')) {
        continue
      }
      const tokens = tokenizeSimpleShellLine(trimmed)
      if (tokens[0] !== 'exec' || tokens.length < 2) {
        continue
      }
      let cursor = tokens[1] === '-a' && tokens.length > 3 ? 3 : 1
      if (tokens[cursor] === 'env' || tokens[cursor] === '/usr/bin/env') {
        cursor += 1
        while (tokens[cursor]?.startsWith('-')) {
          cursor += 1
        }
      }
      const program = tokens[cursor]
      if (!program) {
        continue
      }
      const interpreter = basename(program)
        .replace(/\.exe$/i, '')
        .toLowerCase()
      const script = agentModelCatalogScriptEntry(interpreter, tokens.slice(cursor + 1))
      const rawTarget = script ?? program
      const resolved = expandWrapperBaseDir(rawTarget, wrapperDir)
      if (resolved) {
        return resolved
      }
    }
    return null
  }
  // Windows npm/pnpm `.cmd` shims launch `%dp0%\...\cli.js` or `%~dp0...\cli.js` (after checking `%dp0%\node.exe`).
  const jsMatch = /["']?((?:%~dp0|%dp0%)[\\/]?[^"'%*\r\n]+?\.[cm]?js)["']?/i.exec(text)
  if (jsMatch) {
    return expandWrapperBaseDir(jsMatch[1]!, wrapperDir)
  }
  for (const match of text.matchAll(/["']?((?:%~dp0|%dp0%)[\\/]?[^"'%*\r\n]+?\.exe)["']?/gi)) {
    const candidate = expandWrapperBaseDir(match[1]!, wrapperDir)
    if (candidate && !/^(node|nodejs|bun|deno)\.exe$/i.test(basename(candidate))) {
      return candidate
    }
  }
  return null
}

function parseJsStubTarget(text: string, stubPath: string): string | null {
  if (!/\.[cm]?js$/i.test(stubPath)) {
    return null
  }
  const match =
    /(?:createRequire\([^)]*\)|require|import)\s*\(\s*["'](\.[^"'\r\n]+?\.[cm]?js)["']\s*\)/.exec(
      text
    )
  return match ? resolve(dirname(stubPath), match[1]!) : null
}

/** Returns `undefined` on transient I/O failure (not cached), `null` when confirmed non-wrapper. */
async function cachedWrapperTarget(
  entry: FileIdentity,
  parse: (text: string, path: string) => string | null,
  tag: 'wrapper' | 'stub'
): Promise<string | null | undefined> {
  if (entry.size === 0 || entry.size > MAX_WRAPPER_BYTES) {
    return null
  }
  const cacheKey = JSON.stringify([tag, ...entry.stamp])
  if (wrapperTargetCache.has(cacheKey)) {
    return wrapperTargetCache.get(cacheKey) ?? null
  }
  const text = await readSmallTextFile(entry.target, MAX_WRAPPER_BYTES)
  if (text === undefined) {
    return undefined
  }
  const target = text ? parse(text, entry.target) : null
  wrapperTargetCache.set(cacheKey, target)
  return target
}

/** Follow shell/.cmd wrappers and tiny JS launcher stubs, and stamp the owning package.json when present. */
async function installPackageStamps(
  entry: FileIdentity,
  failClosed = false
): Promise<unknown[] | null> {
  const stamps: unknown[] = []
  let effective = entry.target
  const wrapped = await cachedWrapperTarget(
    entry,
    (t, p) => parseWrapperTarget(t, p) ?? parseJsStubTarget(t, p),
    'wrapper'
  )
  if (failClosed && wrapped === undefined) {
    return null
  }
  if (wrapped && wrapped !== entry.target) {
    const wrappedId = await fileIdentity(wrapped)
    if (failClosed && !wrappedId) {
      return null
    }
    stamps.push(
      wrappedId ? (failClosed ? stableStamp(wrappedId) : wrappedId.stamp) : [wrapped, 'unknown']
    )
    if (wrappedId) {
      effective = wrappedId.target
      const nested = /\.[cm]?js$/i.test(effective)
        ? await cachedWrapperTarget(wrappedId, parseJsStubTarget, 'stub')
        : null
      if (failClosed && nested === undefined) {
        return null
      }
      if (nested && nested !== effective) {
        const nestedId = failClosed ? await fileIdentity(nested) : null
        if (failClosed && !nestedId) {
          return null
        }
        stamps.push(failClosed ? stableStamp(nestedId!) : await fileStamp(nested))
      }
    }
  }
  let dir = dirname(effective)
  for (let depth = 0; depth <= 2; depth += 1) {
    const candidate = join(dir, 'package.json')
    const pkgInfo = await stat(candidate).catch((err: NodeJS.ErrnoException) =>
      failClosed && err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR' ? ('error' as const) : null
    )
    if (pkgInfo === 'error') {
      return null
    }
    if (pkgInfo?.isFile()) {
      const pkgId = failClosed ? await fileIdentity(candidate) : null
      if (failClosed && !pkgId) {
        return null
      }
      stamps.push(failClosed ? stableStamp(pkgId!) : await fileStamp(candidate, true))
      break
    }
    const parent = dirname(dir)
    if (parent === dir || !PACKAGE_SUBDIRS.has(basename(dir).toLowerCase())) {
      break
    }
    dir = parent
  }
  return stamps
}

async function fileStamp(
  path: string,
  byContent = false,
  digestFor?: (bytes: Buffer) => string | undefined
): Promise<unknown> {
  if (!byContent) {
    return (await fileIdentity(path))?.stamp ?? [path, 'unknown']
  }
  try {
    const target = await realpath(path)
    const opened = await openLocalRegularFile(target).catch(() => null)
    if (!opened) {
      const info = await stat(target)
      return [target, info.ino, info.size, info.ctimeMs, info.mtimeMs]
    }
    const { handle, stats: info } = opened
    const identity = [target, info.ino, info.size, info.ctimeMs, info.mtimeMs]
    try {
      if (info.size > MAX_HASHED_CONFIG_BYTES) {
        return identity
      }
      // A launch may atomically rewrite settings with identical bytes; a new inode or time with the
      // same bytes must not look like a change, or every probe would expire its own listing.
      const bytes = await readLocalFileBounded(handle, MAX_HASHED_CONFIG_BYTES, info.size)
      const digest = digestFor?.(bytes) ?? createHash('sha256').update(bytes).digest('hex')
      return [target, 'sha256', digest]
    } catch {
      // A config that grew past the cap or cannot be read (e.g. Windows EBUSY) keeps the identity stamp.
      return identity
    } finally {
      await handle.close().catch(() => undefined)
    }
  } catch {
    return [path, 'unknown']
  }
}

const PROVIDER_CATALOG_STORE = 'models-store.json'

function jsonObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Pi persists fetched provider catalogs here and rewrites `checkedAt` on every refresh, so stamp only
 * what its listing shows. Other config files keep the plain content hash.
 */
export function providerCatalogStoreDigest(bytes: Buffer, file: string): string | undefined {
  if (basename(file) !== PROVIDER_CATALOG_STORE) {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
  const store = jsonObject(parsed)
  if (!store) {
    return undefined
  }
  const catalog = Object.entries(store)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([provider, value]) => {
      const entry = jsonObject(value)
      const models = Array.isArray(entry?.models)
        ? entry.models
            .map((model) => {
              const row = jsonObject(model)
              const levels = jsonObject(row?.thinkingLevelMap)
              return JSON.stringify([
                row?.id,
                row?.name,
                row?.reasoning,
                levels &&
                  Object.entries(levels).sort(([left], [right]) => left.localeCompare(right))
              ])
            })
            .sort()
        : null
      return [provider, models]
    })
  return createHash('sha256').update(JSON.stringify(catalog)).digest('hex')
}

/** Observe executable + wrapper/script/package identity without running the CLI; null when unreadable so callers fail closed. */
export async function agentExecutableStamp(input: CommandStampInput): Promise<string | null> {
  const paths = input.command ? await resolveCommandPaths(input) : null
  const execId = paths ? await fileIdentity(paths.executable) : null
  const scriptId = execId && paths?.script ? await fileIdentity(paths.script) : null
  const extras =
    execId && (!paths?.script || scriptId)
      ? await installPackageStamps(scriptId ?? execId, true)
      : null
  return extras
    ? JSON.stringify([stableStamp(execId!), scriptId ? stableStamp(scriptId) : null, extras])
    : null
}

/** Observe install/config identity without running the CLI; config contents are only hashed. */
export async function agentModelCatalogInputStamp(input: {
  command: string
  prefixArgs?: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
  configFiles?: readonly string[]
  configDigest?: (bytes: Buffer, file: string) => string | undefined
  onCommandStamp?: (stamp: string) => void
  referencedFileFor?: (bytes: Buffer, file: string) => string | undefined
  credentialFiles?: readonly string[]
  onConfigFileRead?: (file: string, bytes: Buffer) => void
  onExecutable?: (identity: FileIdentity | null) => void
  /** Follow static wrapper scripts, JS launcher stubs, and owning package.json (opt-in to preserve persisted stamps). */
  inspectInstallPackage?: boolean
}): Promise<string> {
  const { executable, script } = await resolveCommandPaths(input)
  const env = Object.entries(input.env)
    .filter(([key]) => CATALOG_ENV.test(key))
    .sort(([left], [right]) => left.localeCompare(right))
  const executableIdentity = await fileIdentity(executable)
  input.onExecutable?.(executableIdentity)
  const scriptIdentity = script ? await fileIdentity(script) : null
  const entryIdentity = script ? scriptIdentity : executableIdentity
  const installPackage =
    input.inspectInstallPackage && entryIdentity
      ? ((await installPackageStamps(entryIdentity)) ?? [])
      : []
  const invocation = [
    executableIdentity?.stamp ?? [executable, 'unknown'],
    script ? (scriptIdentity?.stamp ?? [script, 'unknown']) : null,
    input.prefixArgs ?? [],
    env
  ]
  input.onCommandStamp?.(
    createHash('sha256')
      .update(JSON.stringify([...invocation, [], []]))
      .digest('hex')
  )
  const payload: unknown[] = [
    ...invocation,
    await Promise.all(
      (input.configFiles ?? []).map(async (file) => {
        let referenced: string | undefined
        const resolvedFile = resolve(input.cwd, file)
        const stamp = await fileStamp(resolvedFile, true, (bytes) => {
          input.onConfigFileRead?.(file, bytes)
          referenced = input.referencedFileFor?.(bytes, resolvedFile)
          return input.configDigest?.(bytes, resolvedFile)
        })
        return referenced ? [stamp, await fileStamp(referenced, true)] : stamp
      })
    ),
    await Promise.all(
      (input.credentialFiles ?? []).map((file) => fileStamp(resolve(input.cwd, file)))
    )
  ]
  if (installPackage.length > 0) {
    payload.push(installPackage)
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}
