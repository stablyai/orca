import { randomUUID } from 'node:crypto'
import { chmod, lstat, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { posix, resolve, win32 } from 'node:path'
import '../../filesystem/atomic-file-publication'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import { runSerializedForClaudeConfig, underClaudeConfigLock } from './claude-global-config-lock'
import { createClaudeGlobalConfig } from './claude-global-config-creation'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { runWslProcess } from '../../wsl/execution/wsl-runner'

export type ClaudeTrustPathStyle = 'posix' | 'win32'

export type ClaudeFolderTrustOutcome =
  | 'granted'
  | 'unchanged'
  | 'missing-config'
  | 'locked'
  | 'unreadable'

type ClaudeConfigEnv = {
  CLAUDE_CONFIG_DIR?: string
  CLAUDE_CODE_CUSTOM_OAUTH_URL?: string
}

function pathApi(style: ClaudeTrustPathStyle): typeof posix {
  return style === 'win32' ? win32 : posix
}

/** Claude looks up NFC `path.normalize` output, with `/` separators on Windows. */
export function toClaudeTrustKey(folderPath: string, style: ClaudeTrustPathStyle): string {
  const normalized = pathApi(style).normalize(folderPath.normalize('NFC'))
  return style === 'win32' ? normalized.replaceAll('\\', '/') : normalized
}

/** Claude prefers legacy .config.json, then .claude.json under CLAUDE_CONFIG_DIR or home. */
export function resolveClaudeGlobalConfigFile(args: {
  env: ClaudeConfigEnv
  homeDir: string
  style: ClaudeTrustPathStyle
  exists: (filePath: string) => boolean
}): string {
  const { join } = pathApi(args.style)
  const legacyDir = (args.env.CLAUDE_CONFIG_DIR ?? join(args.homeDir, '.claude')).normalize('NFC')
  const legacyFile = join(legacyDir, '.config.json')
  if (args.exists(legacyFile)) {
    return legacyFile
  }
  const suffix = args.env.CLAUDE_CODE_CUSTOM_OAUTH_URL ? '-custom-oauth' : ''
  return join(args.env.CLAUDE_CONFIG_DIR || args.homeDir, `.claude${suffix}.json`)
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type ClaudeGlobalConfigChange =
  | { kind: 'unchanged' }
  | { kind: 'refuse' }
  | { kind: 'changed'; config: Record<string, unknown> }

export function applyClaudeFolderTrust(
  config: Record<string, unknown>,
  folderKeys: readonly string[]
): ClaudeGlobalConfigChange {
  if (config.projects !== undefined && !isPlainObject(config.projects)) {
    return { kind: 'refuse' }
  }
  const projects: Record<string, unknown> = { ...config.projects }
  const alreadyTrusted = folderKeys.some((key) => {
    const entry = projects[key]
    return isPlainObject(entry) && entry.hasTrustDialogAccepted === true
  })
  if (alreadyTrusted) {
    return { kind: 'unchanged' }
  }
  for (const key of folderKeys) {
    const entry = projects[key]
    projects[key] = isPlainObject(entry)
      ? { ...entry, hasTrustDialogAccepted: true }
      : { hasTrustDialogAccepted: true }
  }
  return { kind: 'changed', config: { ...config, projects } }
}

function isMissingFileError(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

type ConfigTarget = { kind: 'file'; path: string } | { kind: 'missing' } | { kind: 'unreadable' }

/** Resolve symlinks before replacement so the rename preserves the link. */
export async function resolveConfigTarget(configFile: string): Promise<ConfigTarget> {
  try {
    const entry = await lstat(configFile)
    const path = entry.isSymbolicLink() ? await realpath(configFile) : configFile
    return (await stat(path)).isFile() ? { kind: 'file', path } : { kind: 'unreadable' }
  } catch (error) {
    return { kind: isMissingFileError(error) ? 'missing' : 'unreadable' }
  }
}

export async function readConfigAt(
  target: ConfigTarget
): Promise<{ path: string; config: Record<string, unknown> } | 'missing-config' | 'unreadable'> {
  if (target.kind === 'missing') {
    return 'missing-config'
  }
  if (target.kind === 'unreadable') {
    return 'unreadable'
  }
  const config = await readConfigObject(target.path)
  return config ? { path: target.path, config } : 'unreadable'
}

async function readConfigObject(target: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = parseJsonWithoutByteOrderMark(await readFile(target, 'utf-8'))
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

type ReplacementFile = { target: string; path: string }

/** Prepare the replacement with target permissions before writing config data. */
async function createReplacementFile(target: string): Promise<ReplacementFile> {
  const suffix = `.orca-trust-${randomUUID()}.tmp`
  const path = `${target}${suffix}`
  const guestFile = parseWslUncPath(target)
  try {
    if (guestFile) {
      // Copy modes in the guest: Windows exposes synthetic permissions for WSL UNC files.
      await writeFile(path, '', { flag: 'wx' })
      const copied = await runWslProcess({
        distro: guestFile.distro,
        loginPath: 'none',
        program: 'chmod',
        args: [`--reference=${guestFile.linuxPath}`, '--', `${guestFile.linuxPath}${suffix}`]
      })
      if (copied.code !== 0) {
        throw new Error(`could not copy the guest mode of ${target}: ${copied.stderr.trim()}`)
      }
    } else {
      const mode = (await stat(target)).mode & 0o777
      await writeFile(path, '', { flag: 'wx', mode })
      if (process.platform !== 'win32') {
        // Restore bits narrowed by umask.
        await chmod(path, mode)
      }
    }
  } catch (error) {
    await rm(path, { force: true }).catch(() => {})
    throw error
  }
  return { target, path }
}

async function replaceConfig(
  replacement: ReplacementFile,
  config: Record<string, unknown>
): Promise<void> {
  // Reuse the prepared file so its permission bits survive.
  await writeFile(replacement.path, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: 'utf-8',
    flag: 'r+'
  })
  await renameFileWithWindowsRetryAsync(replacement.path, replacement.target)
}

export async function grantClaudeFolderTrust(args: {
  configFile: string
  folderKeys: readonly string[]
}): Promise<ClaudeFolderTrustOutcome> {
  const outcome = await updateClaudeGlobalConfig(
    args.configFile,
    (config) => applyClaudeFolderTrust(config, args.folderKeys),
    { createMissing: true }
  )
  return outcome === 'updated' ? 'granted' : outcome
}

export type ClaudeGlobalConfigUpdateOutcome =
  | Exclude<ClaudeFolderTrustOutcome, 'granted'>
  | 'updated'

/** Keep change pure: it runs before locking and again against the latest config under the lock. */
export function updateClaudeGlobalConfig(
  configFile: string,
  change: (config: Record<string, unknown>) => ClaudeGlobalConfigChange,
  options?: { createMissing?: boolean }
): Promise<ClaudeGlobalConfigUpdateOutcome> {
  return runSerializedForClaudeConfig(configFile, () =>
    updateClaudeGlobalConfigNow({ configFile, change, createMissing: options?.createMissing })
  )
}

async function updateClaudeGlobalConfigNow(args: {
  configFile: string
  change: (config: Record<string, unknown>) => ClaudeGlobalConfigChange
  createMissing?: boolean
}): Promise<ClaudeGlobalConfigUpdateOutcome> {
  const probe = await readConfigAt(await resolveConfigTarget(args.configFile))
  const seed = probe === 'missing-config' && args.createMissing ? args.change({}) : null
  if (seed?.kind === 'changed') {
    // Claude still runs its first-run setup for a config without hasCompletedOnboarding.
    const created = await createClaudeGlobalConfig(args.configFile, seed.config)
    return created === 'exists'
      ? updateClaudeGlobalConfigNow({ ...args, createMissing: false })
      : created
  }
  if (typeof probe === 'string') {
    return probe
  }
  const planned = args.change(probe.config).kind
  if (planned !== 'changed') {
    return planned === 'refuse' ? 'unreadable' : 'unchanged'
  }

  const replacement = await createReplacementFile(probe.path)
  try {
    return await underClaudeConfigLock(args.configFile, async () => {
      const current = await readConfigAt(await resolveConfigTarget(args.configFile))
      if (typeof current === 'string') {
        return current
      }
      if (current.path !== replacement.target) {
        return 'unreadable'
      }
      const change = args.change(current.config)
      if (change.kind === 'refuse') {
        return 'unreadable'
      }
      if (change.kind === 'unchanged') {
        return 'unchanged'
      }
      await replaceConfig(replacement, change.config)
      return 'updated'
    })
  } finally {
    await rm(replacement.path, { force: true }).catch(() => {})
  }
}

export type ClaudeTrustConfigTarget = {
  configFile: string
  keyStyle: ClaudeTrustPathStyle
  /** Maps a host-native path to the path the Claude process sees (WSL UNC → Linux). */
  toClaudePath?: (hostPath: string) => string | null
}

export async function grantClaudeWorkspaceTrust(
  target: ClaudeTrustConfigTarget,
  workspacePath: string
): Promise<ClaudeFolderTrustOutcome> {
  const forms = [resolve(workspacePath)]
  try {
    forms.push(await realpath(workspacePath))
  } catch {
    // The resolved form alone still matches an unsymlinked path.
  }
  const toClaudePath = target.toClaudePath ?? ((hostPath: string) => hostPath)
  const keys = new Set<string>()
  for (const form of forms) {
    const claudePath = toClaudePath(form)
    if (claudePath) {
      keys.add(toClaudeTrustKey(claudePath, target.keyStyle))
    }
  }
  const folderKeys = [...keys]
  return folderKeys.length === 0
    ? 'unchanged'
    : grantClaudeFolderTrust({ configFile: target.configFile, folderKeys })
}
