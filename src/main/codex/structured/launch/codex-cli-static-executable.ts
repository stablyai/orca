import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import {
  openLocalRegularFile,
  readLocalFilePrefix
} from '../../../filesystem/local-file-io/local-regular-file-read'
import {
  CODEX_NATIVE_BASENAME,
  OFFICIAL_CODEX_NPM_ENTRY,
  parseStaticExecWrapperTarget,
  parseStaticPosixCmdShimTarget,
  parseStaticWindowsCmdShimTarget
} from './codex-cli-static-wrappers'

export type StaticCodexExecutableInput = {
  readonly command: string
  readonly prefixArgs: readonly string[]
  readonly customCommand?: boolean
  readonly stamp?: string | null
}
export type StaticExecutableClassification = 'static' | 'cwd-sensitive' | 'io-error'

// Per-directory version-manager shims resolve a different binary per cwd/env.
const CWD_SENSITIVE_SHIM_PATH =
  /[\\/](?:shims|(?:\.?volta|\.proto|aquaproj-aqua|\.hermit)[\\/]bin)[\\/]/i
const SHIM_MANAGER_BINARY =
  /(?:^|[\\/])(?:mise|rtx|asdf|volta-shim|proto-shim|aqua|aqua-proxy|anyenv|nodenv|pyenv|rbenv|fnm|hermit|vfox|devbox|flox|direnv|pkgx|pixi|shim)(?:\.exe)?$/i
const OFFICIAL_CODEX_PACKAGE_JSON = /[\\/]node_modules[\\/]@openai[\\/]codex[\\/]package\.json$/i
const MAX_STATIC_WRAPPER_BYTES = 16384
const NATIVE_HEADER_BYTES = 16
const MACHO_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xbebafeca, 0xcafebabf, 0xbfbafeca
])

function parseStampEntries(stamp: string): { primary: string | null; paths: string[] } {
  try {
    const parsed: unknown = JSON.parse(stamp)
    if (!Array.isArray(parsed)) {
      return { primary: null, paths: [] }
    }
    const paths: string[] = []
    const collect = (entry: unknown): string | null =>
      Array.isArray(entry) && typeof entry[0] === 'string' ? (paths.push(entry[0]), entry[0]) : null
    const primary = collect(parsed[0])
    collect(parsed[1])
    if (Array.isArray(parsed[2])) {
      for (const extra of parsed[2]) {
        collect(extra)
      }
    }
    return { primary, paths }
  } catch {
    return { primary: null, paths: [] }
  }
}

const isShimPathOrBinary = (p: string): boolean =>
  CWD_SENSITIVE_SHIM_PATH.test(p) || SHIM_MANAGER_BINARY.test(p)

const normalizeForCompare = (p: string): string =>
  process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p)

const hasStampedPath = (paths: readonly string[], target: string): boolean => {
  const needle = normalizeForCompare(target)
  return paths.some((entry) => normalizeForCompare(entry) === needle)
}

function isNativeExecutableHeader(prefix: Buffer, filePath: string): boolean {
  if (prefix.length >= 4) {
    if (prefix[0] === 0x7f && prefix[1] === 0x45 && prefix[2] === 0x4c && prefix[3] === 0x46) {
      return true
    }
    const magic = prefix.readUInt32BE(0)
    if (MACHO_MAGICS.has(magic)) {
      return true
    }
    // 0xcafebabe is shared with Java .class (major version >= 45); Mach-O fat nfat_arch is small.
    if (magic === 0xcafebabe && prefix.length >= 8) {
      const nfatArch = prefix.readUInt32BE(4)
      return nfatArch > 0 && nfatArch <= 16
    }
  }
  return prefix.length >= 2 && prefix[0] === 0x4d && prefix[1] === 0x5a && /\.exe$/i.test(filePath)
}

async function readFilePrefix(
  filePath: string,
  maxBytes: number
): Promise<{ prefix: Buffer; size: number } | null> {
  const opened = await openLocalRegularFile(filePath).catch(() => null)
  if (!opened) {
    return null
  }
  try {
    return {
      prefix: await readLocalFilePrefix(opened.handle, maxBytes),
      size: opened.stats.size
    }
  } catch {
    return null
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

/** `pnpm shim add` hard-links pnpm as `codex[.exe]` with a sibling `.pnpm-shim-v1-<name>-target` file. */
async function hasPnpmShimSidecar(filePath: string): Promise<'yes' | 'no' | 'io-error'> {
  const dir = dirname(filePath)
  const base = basename(filePath)
  const stem = base.replace(/\.exe$/i, '')
  const candidates =
    stem === base
      ? [`.pnpm-shim-v1-${base}-target`]
      : [`.pnpm-shim-v1-${stem}-target`, `.pnpm-shim-v1-${base}-target`]
  for (const name of candidates) {
    try {
      await stat(join(dir, name))
      return 'yes'
    } catch (err) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return 'io-error'
      }
    }
  }
  return 'no'
}

async function verifyNativeCodexBinary(
  filePath: string,
  prefix: Buffer
): Promise<StaticExecutableClassification> {
  if (
    !isNativeExecutableHeader(prefix, filePath) ||
    !CODEX_NATIVE_BASENAME.test(basename(filePath))
  ) {
    return 'cwd-sensitive'
  }
  const sidecar = await hasPnpmShimSidecar(filePath)
  return sidecar === 'io-error' ? 'io-error' : sidecar === 'yes' ? 'cwd-sensitive' : 'static'
}

/**
 * Recognizes standard static Codex installs (native codex-named binaries, official @openai/codex
 * npm entries, or strict static wrappers whose target is stamped) that may share `--version`
 * across workspaces. Scripts, shims, pnpm native shims, and foreign launchers fail closed as
 * `cwd-sensitive` (a standalone custom native binary literally named `codex` without a sidecar
 * cannot be distinguished statically).
 */
export async function classifyStaticCodexExecutable(
  t: StaticCodexExecutableInput
): Promise<StaticExecutableClassification> {
  if (
    t.customCommand === true ||
    !t.command ||
    !isAbsolute(t.command) ||
    t.prefixArgs.length > 0 ||
    !t.stamp ||
    CWD_SENSITIVE_SHIM_PATH.test(t.command)
  ) {
    return 'cwd-sensitive'
  }
  const { primary, paths } = parseStampEntries(t.stamp)
  if (!primary || paths.some(isShimPathOrBinary)) {
    return 'cwd-sensitive'
  }
  const hasOfficialPkg = paths.some((p) => OFFICIAL_CODEX_PACKAGE_JSON.test(p))
  if (OFFICIAL_CODEX_NPM_ENTRY.test(primary) && hasOfficialPkg) {
    return 'static'
  }
  const file = await readFilePrefix(primary, MAX_STATIC_WRAPPER_BYTES)
  if (!file) {
    return 'io-error'
  }
  if (isNativeExecutableHeader(file.prefix, primary)) {
    return verifyNativeCodexBinary(primary, file.prefix)
  }
  if (file.size === 0 || file.size > MAX_STATIC_WRAPPER_BYTES || file.prefix.includes(0)) {
    return 'cwd-sensitive'
  }
  const text = file.prefix.toString('utf8')
  const wrapper =
    parseStaticExecWrapperTarget(text) ??
    parseStaticPosixCmdShimTarget(text, primary) ??
    parseStaticWindowsCmdShimTarget(text, primary)
  if (!wrapper || isShimPathOrBinary(wrapper.target)) {
    return 'cwd-sensitive'
  }
  let realTarget: string
  try {
    realTarget = await realpath(wrapper.target)
  } catch (err) {
    const code = typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'cwd-sensitive' : 'io-error'
  }
  if (isShimPathOrBinary(realTarget) || !hasStampedPath(paths, realTarget)) {
    return 'cwd-sensitive'
  }
  if (wrapper.isNpmEntry) {
    return OFFICIAL_CODEX_NPM_ENTRY.test(realTarget) && hasOfficialPkg ? 'static' : 'cwd-sensitive'
  }
  const targetFile = await readFilePrefix(realTarget, NATIVE_HEADER_BYTES)
  if (!targetFile) {
    return 'io-error'
  }
  return verifyNativeCodexBinary(realTarget, targetFile.prefix)
}

/** Deduplicates and caches static-executable checks per (command, stamp), never caching I/O errors. */
export class StaticCodexExecutableCache {
  private readonly cache = new BoundedMap<string, boolean>({ maxEntries: 64 })
  private readonly inFlight = new Map<string, Promise<boolean>>()
  private generation = 0

  clear(): void {
    this.generation += 1
    this.cache.clear()
    this.inFlight.clear()
  }

  async isCwdSensitive(t: StaticCodexExecutableInput): Promise<boolean> {
    // Fail closed when stamp is missing: we cannot verify target identity or invalidate infinite TTL.
    if (
      t.customCommand === true ||
      !t.command ||
      !isAbsolute(t.command) ||
      t.prefixArgs.length > 0 ||
      !t.stamp
    ) {
      return true
    }
    const key = JSON.stringify([t.command, t.stamp])
    const cached = this.cache.get(key)
    if (cached !== undefined) {
      return !cached
    }
    const existing = this.inFlight.get(key)
    if (existing) {
      return !(await existing)
    }
    const gen = this.generation
    const pending = classifyStaticCodexExecutable(t)
      .then((result) => {
        if (result !== 'io-error' && this.generation === gen) {
          this.cache.set(key, result === 'static')
        }
        return result === 'static'
      })
      .catch(() => false)
      .finally(() => {
        if (this.inFlight.get(key) === pending) {
          this.inFlight.delete(key)
        }
      })
    this.inFlight.set(key, pending)
    return !(await pending)
  }
}
