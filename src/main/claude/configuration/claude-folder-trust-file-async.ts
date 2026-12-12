import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, posix, resolve, win32 } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import {
  toClaudeTrustKey,
  type ClaudeTrustConfigTarget,
  type ClaudeTrustPathStyle
} from './claude-folder-trust-file'

type ClaudeConfigEnv = {
  CLAUDE_CONFIG_DIR?: string
  CLAUDE_CODE_CUSTOM_OAUTH_URL?: string
} & Record<string, string | undefined>

export type ClaudeConfigFileStat = {
  isFile: () => boolean
  size: number | bigint
  mode: number | bigint
  dev?: number | bigint
  ino?: number | bigint
  ctimeNs?: bigint
}

const MAX_EXACT_NAME_CACHE = 64
const EXACT_NAME_TTL_MS = 5_000
const EXACT_NAME_RETRY_MS = 2_000
const exactLegacyNameCache = new Map<
  string,
  { revision: string; exact: boolean; expiresAt: number }
>()
const pendingExactLegacyChecks = new Map<string, Promise<boolean>>()

function pathApi(style: ClaudeTrustPathStyle): typeof posix {
  return style === 'win32' ? win32 : posix
}

/** Skip directory reads over Windows-to-WSL 9P UNC paths, which always back Linux ext4. */
function needsExactLegacyCaseCheck(legacyFile: string): boolean {
  return parseWslUncPath(legacyFile) === null
}

function legacyStatRevision(fileStat: ClaudeConfigFileStat): string | null {
  return fileStat.dev !== undefined && fileStat.ino !== undefined && fileStat.ctimeNs !== undefined
    ? `${fileStat.dev}:${fileStat.ino}:${fileStat.ctimeNs}`
    : null
}

function readCachedExactLegacyName(legacyFile: string, revision: string): boolean | undefined {
  const cached = exactLegacyNameCache.get(legacyFile)
  return cached?.revision === revision && Date.now() < cached.expiresAt ? cached.exact : undefined
}

function cacheExactLegacyName(
  legacyFile: string,
  revision: string,
  exact: boolean,
  ephemeral = false
): void {
  if (!exactLegacyNameCache.has(legacyFile) && exactLegacyNameCache.size >= MAX_EXACT_NAME_CACHE) {
    const oldest = exactLegacyNameCache.keys().next().value
    if (oldest !== undefined) {
      exactLegacyNameCache.delete(oldest)
    }
  }
  // Bounded TTL lets symlink renames and transient listing failures recover without a target stat change.
  const ttlMs = ephemeral || !exact ? EXACT_NAME_RETRY_MS : EXACT_NAME_TTL_MS
  exactLegacyNameCache.set(legacyFile, { revision, exact, expiresAt: Date.now() + ttlMs })
}

/** The legacy `.config.json` and primary `.claude.json` paths Claude considers for an env. */
export function claudeGlobalConfigCandidates(args: {
  env: ClaudeConfigEnv
  homeDir: string
  style: ClaudeTrustPathStyle
  /** Working directory Claude resolves a relative CLAUDE_CONFIG_DIR against. */
  cwd?: string
}): { legacyFile: string; primaryFile: string } {
  const { join: joinPath, resolve: resolvePath } = pathApi(args.style)
  const platform = args.style === 'win32' ? 'win32' : 'linux'
  const rawConfigDir = readEnvironmentVariable(args.env, 'CLAUDE_CONFIG_DIR', platform)
  const configDir = rawConfigDir && args.cwd ? resolvePath(args.cwd, rawConfigDir) : rawConfigDir
  const customOauth = readEnvironmentVariable(args.env, 'CLAUDE_CODE_CUSTOM_OAUTH_URL', platform)
  const legacyDir = (configDir ?? joinPath(args.homeDir, '.claude')).normalize('NFC')
  const suffix = customOauth ? '-custom-oauth' : ''
  return {
    legacyFile: joinPath(legacyDir, '.config.json'),
    primaryFile: joinPath(configDir || args.homeDir, `.claude${suffix}.json`)
  }
}

/** Matches Claude Code 2.1.x: ignore non-file, 0-byte read-only, 0-byte beside primary, or wrong-cased legacy `.config.json`. */
export function shouldPreferLegacyClaudeConfig(
  legacyStat: ClaudeConfigFileStat | null,
  primaryStat: ClaudeConfigFileStat | null,
  hasExactLegacyEntry: () => boolean
): boolean {
  if (!legacyStat?.isFile()) {
    return false
  }
  const legacySize = Number(legacyStat.size)
  if (legacySize === 0 && (Number(legacyStat.mode) & 0o222) === 0) {
    return false
  }
  if (legacySize === 0) {
    return primaryStat === null
  }
  if (primaryStat?.isFile() && Number(primaryStat.size) > 0 && !hasExactLegacyEntry()) {
    return false
  }
  return true
}

/** Claude prefers a valid legacy `.config.json`, then `.claude.json` under CLAUDE_CONFIG_DIR or home. */
export function resolveClaudeGlobalConfigFile<
  TStat extends ClaudeConfigFileStat = ClaudeConfigFileStat
>(args: {
  env: ClaudeConfigEnv
  homeDir: string
  style: ClaudeTrustPathStyle
  stat: (filePath: string) => TStat | null
  readDirNames?: (dirPath: string) => string[] | null
}): string {
  const { legacyFile, primaryFile } = claudeGlobalConfigCandidates(args)
  const legacyStat = args.stat(legacyFile)
  if (
    !legacyStat?.isFile() ||
    (Number(legacyStat.size) === 0 && (Number(legacyStat.mode) & 0o222) === 0)
  ) {
    return primaryFile
  }
  const revision = legacyStatRevision(legacyStat)
  if (
    Number(legacyStat.size) > 0 &&
    (!args.readDirNames ||
      !needsExactLegacyCaseCheck(legacyFile) ||
      (revision !== null && readCachedExactLegacyName(legacyFile, revision) === true))
  ) {
    return legacyFile
  }
  const primaryStat = args.stat(primaryFile)
  return shouldPreferLegacyClaudeConfig(legacyStat, primaryStat, () => {
    if (!args.readDirNames || !needsExactLegacyCaseCheck(legacyFile)) {
      return true
    }
    const cached = revision !== null ? readCachedExactLegacyName(legacyFile, revision) : undefined
    if (cached !== undefined) {
      return cached
    }
    const api = pathApi(args.style)
    const names = args.readDirNames(api.dirname(legacyFile))
    const exact = names === null ? true : names.includes(api.basename(legacyFile))
    if (revision !== null) {
      cacheExactLegacyName(legacyFile, revision, exact, names === null)
    }
    return exact
  })
    ? legacyFile
    : primaryFile
}

async function hasExactLegacyEntryAsync(
  legacyFile: string,
  revision: string,
  style: ClaudeTrustPathStyle
): Promise<boolean> {
  if (!needsExactLegacyCaseCheck(legacyFile)) {
    return true
  }
  const cached = readCachedExactLegacyName(legacyFile, revision)
  if (cached !== undefined) {
    return cached
  }
  const pendingKey = `${legacyFile}\0${revision}`
  const running = pendingExactLegacyChecks.get(pendingKey)
  if (running) {
    return running
  }
  const api = pathApi(style)
  const check = (async () => {
    let exact: boolean
    let failed = false
    try {
      exact = (await readdir(api.dirname(legacyFile))).includes(api.basename(legacyFile))
    } catch (error) {
      // Match Claude Code: only ENOENT/ENOTDIR drops legacy; permission or fd errors keep it.
      exact = !isDefinitiveAbsence(error)
      failed = exact
    }
    cacheExactLegacyName(legacyFile, revision, exact, failed)
    return exact
  })().finally(() => {
    if (pendingExactLegacyChecks.get(pendingKey) === check) {
      pendingExactLegacyChecks.delete(pendingKey)
    }
  })
  pendingExactLegacyChecks.set(pendingKey, check)
  return check
}

async function preferLegacyClaudeConfigFileAsync(
  legacyFile: string,
  primaryFile: string,
  style: ClaudeTrustPathStyle
): Promise<boolean> {
  const legacyStat = await stat(legacyFile, { bigint: true }).catch(() => null)
  if (
    !legacyStat?.isFile() ||
    (legacyStat.size === 0n && (Number(legacyStat.mode) & 0o222) === 0)
  ) {
    return false
  }
  if (legacyStat.size > 0n) {
    if (!needsExactLegacyCaseCheck(legacyFile)) {
      return true
    }
    const revision = `${legacyStat.dev}:${legacyStat.ino}:${legacyStat.ctimeNs}`
    if (readCachedExactLegacyName(legacyFile, revision) === true) {
      return true
    }
    const primaryStat = await stat(primaryFile, { bigint: true }).catch(() => null)
    const exactLegacyEntry =
      primaryStat?.isFile() && primaryStat.size > 0n
        ? await hasExactLegacyEntryAsync(legacyFile, revision, style)
        : true
    return shouldPreferLegacyClaudeConfig(legacyStat, primaryStat, () => exactLegacyEntry)
  }
  const primaryStat = await stat(primaryFile, { bigint: true }).catch(() => null)
  return shouldPreferLegacyClaudeConfig(legacyStat, primaryStat, () => true)
}

export async function resolveClaudeGlobalConfigFileAsync(args: {
  env: ClaudeConfigEnv
  homeDir: string
  style: ClaudeTrustPathStyle
  cwd?: string
}): Promise<string> {
  const { legacyFile, primaryFile } = claudeGlobalConfigCandidates(args)
  return (await preferLegacyClaudeConfigFileAsync(legacyFile, primaryFile, args.style))
    ? legacyFile
    : primaryFile
}

export async function resolveLocalClaudeTrustConfigAsync(args: {
  workspacePath: string
  env: Record<string, string | undefined>
  claudeAuth: ClaudeRuntimeAuthPreparation | null
  wslDistro: string | null
}): Promise<ClaudeTrustConfigTarget | null> {
  const { claudeAuth } = args
  if (claudeAuth?.runtime === 'wsl' || args.wslDistro || parseWslUncPath(args.workspacePath)) {
    if (
      claudeAuth?.runtime !== 'wsl' ||
      !claudeAuth.wslLinuxConfigDir ||
      !parseWslUncPath(args.workspacePath)
    ) {
      return null
    }
    const legacyFile = join(claudeAuth.configDir, '.config.json')
    const primaryFile = claudeAuth.envPatch.CLAUDE_CONFIG_DIR
      ? join(claudeAuth.configDir, '.claude.json')
      : join(dirname(claudeAuth.configDir), '.claude.json')
    const hasLegacy = await preferLegacyClaudeConfigFileAsync(
      legacyFile,
      primaryFile,
      process.platform === 'win32' ? 'win32' : 'posix'
    )
    return {
      configFile: hasLegacy ? legacyFile : primaryFile,
      keyStyle: 'posix',
      toClaudePath: (hostPath) => parseWslUncPath(hostPath)?.linuxPath ?? null
    }
  }
  const style = process.platform === 'win32' ? 'win32' : 'posix'
  const homeDir =
    readEnvironmentVariable(
      args.env,
      style === 'win32' ? 'USERPROFILE' : 'HOME',
      process.platform
    ) || homedir()
  return {
    configFile: await resolveClaudeGlobalConfigFileAsync({
      env: args.env,
      homeDir,
      style,
      cwd: args.workspacePath
    }),
    keyStyle: style
  }
}

/** `claudeTrustKeysForHostPath` without blocking: the resolved and real forms of the path. */
export async function claudeTrustKeysForHostPathAsync(
  workspacePath: string,
  keyStyle: ClaudeTrustPathStyle
): Promise<string[]> {
  const real = await realpath(workspacePath).catch(() => null)
  const forms = [resolve(workspacePath), ...(real ? [real] : [])]
  return [...new Set(forms.map((form) => toClaudeTrustKey(form, keyStyle)))]
}
