import { randomUUID } from 'node:crypto'
import { chmod, lstat, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, posix, resolve, win32 } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { runSerializedForClaudeConfig, underClaudeConfigLock } from './claude-global-config-lock'
import { createClaudeGlobalConfig } from './claude-global-config-creation'
import { enclosingCheckoutRoot } from './claude-git-trust-root'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { isPlainRecord } from '#shared/validation/plain-record'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

export {
  claudeGlobalConfigCandidates,
  resolveClaudeGlobalConfigFile,
  shouldPreferLegacyClaudeConfig
} from './claude-folder-trust-file-async'

export type ClaudeTrustPathStyle = 'posix' | 'win32'

type ClaudeFolderTrustOutcome = 'granted' | 'unchanged' | 'missing-config' | 'locked' | 'unreadable'

function pathApi(style: ClaudeTrustPathStyle): typeof posix {
  return style === 'win32' ? win32 : posix
}

/** Claude looks up NFC `path.normalize` output, with `/` separators on Windows. */
export function toClaudeTrustKey(folderPath: string, style: ClaudeTrustPathStyle): string {
  const normalized = pathApi(style).normalize(folderPath.normalize('NFC'))
  return style === 'win32' ? normalized.replaceAll('\\', '/') : normalized
}

type ClaudeGlobalConfigChange =
  | { kind: 'unchanged' }
  | { kind: 'refuse' }
  | { kind: 'changed'; config: Record<string, unknown> }

function applyClaudeFolderTrust(
  config: Record<string, unknown>,
  folderKeys: readonly string[]
): ClaudeGlobalConfigChange {
  if (config.projects !== undefined && !isPlainRecord(config.projects)) {
    return { kind: 'refuse' }
  }
  const projects: Record<string, unknown> = { ...config.projects }
  const alreadyTrusted = folderKeys.every((key) => {
    const entry = projects[key]
    return isPlainRecord(entry) && entry.hasTrustDialogAccepted === true
  })
  if (alreadyTrusted) {
    return { kind: 'unchanged' }
  }
  for (const key of folderKeys) {
    const entry = projects[key]
    projects[key] = isPlainRecord(entry)
      ? { ...entry, hasTrustDialogAccepted: true }
      : { hasTrustDialogAccepted: true }
  }
  return { kind: 'changed', config: { ...config, projects } }
}

type ConfigTarget = { kind: 'file'; path: string } | { kind: 'missing' } | { kind: 'unreadable' }

/** Resolve symlinks before replacement so the rename preserves the link. */
async function resolveConfigTarget(configFile: string): Promise<ConfigTarget> {
  try {
    const entry = await lstat(configFile)
    const path = entry.isSymbolicLink() ? await realpath(configFile) : configFile
    return (await stat(path)).isFile() ? { kind: 'file', path } : { kind: 'unreadable' }
  } catch (error) {
    return { kind: isDefinitiveAbsence(error) ? 'missing' : 'unreadable' }
  }
}

async function readConfigAt(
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
    return isPlainRecord(parsed) ? parsed : null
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

type ClaudeGlobalConfigUpdateOutcome = Exclude<ClaudeFolderTrustOutcome, 'granted'> | 'updated'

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

/** Claude stores real paths; the resolved form alone still matches an unsymlinked path. */
async function workspaceTrustForms(path: string): Promise<string[]> {
  const resolved = resolve(path)
  const real = await realpath(path).catch(() => resolved)
  return [...new Set([resolved, real])]
}

function workspaceTrustKey(target: ClaudeTrustConfigTarget, hostPath: string): string | null {
  const claudePath = target.toClaudePath ? target.toClaudePath(hostPath) : hostPath
  return claudePath ? toClaudeTrustKey(claudePath, target.keyStyle) : null
}

export async function grantClaudeWorkspaceTrust(
  target: ClaudeTrustConfigTarget,
  workspacePath: string,
  extraPaths: readonly string[] = []
): Promise<ClaudeFolderTrustOutcome> {
  const keys = new Set<string>()
  for (const candidate of [workspacePath, ...extraPaths]) {
    for (const form of await workspaceTrustForms(candidate)) {
      const key = workspaceTrustKey(target, form)
      if (key) {
        keys.add(key)
      }
    }
  }
  const folderKeys = [...keys]
  return folderKeys.length === 0
    ? 'unchanged'
    : grantClaudeFolderTrust({ configFile: target.configFile, folderKeys })
}

/** Whether Claude's saved config trusts the folder: by its own key, one of `extraPaths`, or a folder
 *  above it up to its checkout root. Claude 2.1.358 still asks in a repository under a trusted folder. */
export async function isClaudeWorkspaceTrusted(
  target: ClaudeTrustConfigTarget,
  workspacePath: string,
  extraPaths: readonly string[] = []
): Promise<boolean> {
  const read = await readConfigAt(await resolveConfigTarget(target.configFile))
  if (typeof read === 'string' || !isPlainRecord(read.config.projects)) {
    return false
  }
  const { projects } = read.config
  const trusts = (hostPath: string): boolean => {
    const key = workspaceTrustKey(target, hostPath)
    const entry = key !== null && Object.hasOwn(projects, key) ? projects[key] : null
    return isPlainRecord(entry) && entry.hasTrustDialogAccepted === true
  }
  for (const extraPath of extraPaths) {
    if ((await workspaceTrustForms(extraPath)).some(trusts)) {
      return true
    }
  }
  for (const form of await workspaceTrustForms(workspacePath)) {
    const checkoutRoot = await enclosingCheckoutRoot(form)
    for (let folder = form; ; folder = dirname(folder)) {
      if (trusts(folder)) {
        return true
      }
      if (folder === checkoutRoot || dirname(folder) === folder) {
        break
      }
    }
  }
  return false
}
