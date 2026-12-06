import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { resolveWindowsPathExecutable } from '@orca/process-host/windows-path-executable'
import { findEnclosingGitDir, hasRelocatingGitEnv } from '../../git/source-control/resolve-git-dir'
import { gitHomeDirectories } from '../../git/source-control/input-stamps/stamped-git-config-parser'
import { getDiscoveredSystemConfigFiles } from '../../git/source-control/input-stamps/stamped-git-config'
import { DIFF_STAMP_RACY_WRITE_MARGIN_MS } from '../../git/source-control/input-stamps/worktree-diff-stamp'

const MAX_RACY_CONFIG_HASH_BYTES = 64 * 1024

export type ConfigFileStats = {
  mtimeMs: number
  ctimeMs: number
  size: number
  ino: string
  contentHash?: string
}

export type LocalGitConfigRoots = {
  headPath: string
  configPaths: readonly string[]
  envSignature: string
}

function isMissingEntryError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export function normalizeConfigPathKey(configPath: string): string {
  return process.platform === 'win32' ? normalize(configPath).toLowerCase() : configPath
}

/** Match Git's `git_env_bool("GIT_CONFIG_NOSYSTEM", 0)` semantics. */
function isGitConfigNoSystemEnabled(raw: string | undefined): boolean {
  if (raw === undefined) {
    return false
  }
  const normalized = raw.trim().toLowerCase()
  if (
    normalized === '' ||
    normalized === '0' ||
    normalized === 'false' ||
    normalized === 'no' ||
    normalized === 'off'
  ) {
    return false
  }
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true
  }
  if (/^-?\d+$/.test(normalized)) {
    return Number(normalized) !== 0
  }
  // Treat unrecognized values conservatively so system configs stay signed.
  return false
}

function windowsGitSystemConfigPaths(): string[] {
  const paths: string[] = []
  try {
    const gitExe = resolveWindowsPathExecutable('git')
    if (isAbsolute(gitExe)) {
      const binDir = dirname(gitExe)
      const parentDir = dirname(binDir)
      const grandParentDir = dirname(parentDir)
      paths.push(
        join(parentDir, 'etc', 'gitconfig'),
        join(parentDir, 'mingw64', 'etc', 'gitconfig'),
        join(grandParentDir, 'etc', 'gitconfig')
      )
    }
  } catch {
    // Fall back to standard ProgramFiles locations.
  }
  const programFiles = process.env.PROGRAMFILES || process.env.ProgramFiles
  if (programFiles) {
    paths.push(
      join(programFiles, 'Git', 'etc', 'gitconfig'),
      join(programFiles, 'Git', 'mingw64', 'etc', 'gitconfig')
    )
  }
  return paths
}

export function hasUnsignableGitConfigEnv(): boolean {
  if (hasRelocatingGitEnv()) {
    return true
  }
  const count = process.env.GIT_CONFIG_COUNT
  if (count !== undefined && count !== '' && count !== '0') {
    return true
  }
  return Boolean(process.env.GIT_CONFIG_PARAMETERS)
}

export function gitConfigEnvSignatureKey(): string {
  const env = process.env
  return JSON.stringify([
    env.GIT_CONFIG_NOSYSTEM ?? null,
    env.GIT_CONFIG_SYSTEM ?? null,
    env.GIT_CONFIG_GLOBAL ?? null,
    env.HOME ?? null,
    env.XDG_CONFIG_HOME ?? null,
    env.USERPROFILE ?? null,
    env.HOMEDRIVE ?? null,
    env.HOMEPATH ?? null,
    env.PROGRAMDATA ?? null
  ])
}

/** Resolve repo-local config roots only (`commonDir/config` and `gitDir/config.worktree`). */
export async function resolveRepoLocalGitConfigRoots(
  repoPath: string
): Promise<{ headPath: string; configPaths: readonly string[] } | null> {
  const located = await findEnclosingGitDir(repoPath, {})
  if (!located) {
    return null
  }
  return {
    headPath: join(located.gitDir, 'HEAD'),
    configPaths: [join(located.commonDir, 'config'), join(located.gitDir, 'config.worktree')]
  }
}

/** Resolve global/XDG/system config roots (with relative env overrides resolved against `repoPath` cwd). */
export async function resolveGlobalAndSystemGitConfigRoots(
  repoPath: string
): Promise<LocalGitConfigRoots | null> {
  if (hasUnsignableGitConfigEnv()) {
    return null
  }
  const located = await findEnclosingGitDir(repoPath, {})
  if (!located) {
    return null
  }
  const { home, xdgConfigHome } = gitHomeDirectories()
  const globalPaths =
    process.env.GIT_CONFIG_GLOBAL !== undefined
      ? process.env.GIT_CONFIG_GLOBAL
        ? [resolve(repoPath, process.env.GIT_CONFIG_GLOBAL)]
        : []
      : [join(xdgConfigHome, 'git', 'config'), join(home, '.gitconfig')]

  const systemPaths: string[] = []
  if (!isGitConfigNoSystemEnabled(process.env.GIT_CONFIG_NOSYSTEM)) {
    if (process.platform === 'win32' && process.env.PROGRAMDATA) {
      // Git for Windows reads ProgramData\Git\config whenever system config is enabled, even with GIT_CONFIG_SYSTEM.
      systemPaths.push(join(process.env.PROGRAMDATA, 'Git', 'config'))
    }
    if (process.env.GIT_CONFIG_SYSTEM !== undefined) {
      if (process.env.GIT_CONFIG_SYSTEM) {
        systemPaths.push(resolve(repoPath, process.env.GIT_CONFIG_SYSTEM))
      }
    } else if (process.platform === 'win32') {
      systemPaths.push(...windowsGitSystemConfigPaths(), ...getDiscoveredSystemConfigFiles())
    } else {
      systemPaths.push(
        '/etc/gitconfig',
        '/usr/local/etc/gitconfig',
        '/opt/homebrew/etc/gitconfig',
        ...getDiscoveredSystemConfigFiles()
      )
    }
  }

  return {
    headPath: join(located.gitDir, 'HEAD'),
    configPaths: [...globalPaths, ...systemPaths],
    envSignature: gitConfigEnvSignatureKey()
  }
}

/** Stat a config file with racy-write protection: recent writes hash small files and return the exact bytes read. */
export async function readConfigFileSignatureEntry(configPath: string): Promise<{
  signature: string
  stats: ConfigFileStats | null
  contentText?: string
}> {
  const pathKey = normalizeConfigPathKey(configPath)
  let fileStat
  try {
    fileStat = await stat(configPath)
  } catch (error) {
    if (isMissingEntryError(error)) {
      return { signature: `${pathKey}\0missing`, stats: null }
    }
    throw error
  }
  const ino =
    typeof fileStat.ino === 'number' && Number.isFinite(fileStat.ino) && fileStat.ino !== 0
      ? String(fileStat.ino)
      : '-'
  const nowMs = Date.now()
  const newestMs = Math.max(fileStat.mtimeMs, fileStat.ctimeMs)
  let contentHash: string | undefined
  let contentText: string | undefined
  if (nowMs - newestMs < DIFF_STAMP_RACY_WRITE_MARGIN_MS) {
    if (fileStat.size > MAX_RACY_CONFIG_HASH_BYTES) {
      throw new Error('Recent large config file cannot be proven unchanged')
    }
    try {
      const raw = await readFile(configPath)
      contentHash = createHash('sha256').update(raw).digest('hex')
      contentText = raw.toString('utf8')
    } catch (error) {
      if (isMissingEntryError(error)) {
        return { signature: `${pathKey}\0missing`, stats: null }
      }
      throw error
    }
  }
  const stats: ConfigFileStats = {
    mtimeMs: fileStat.mtimeMs,
    ctimeMs: fileStat.ctimeMs,
    size: fileStat.size,
    ino,
    ...(contentHash ? { contentHash } : {})
  }
  const signature = contentHash
    ? `${pathKey}\0${stats.mtimeMs}\0${stats.ctimeMs}\0${stats.size}\0${stats.ino}\0${contentHash}`
    : `${pathKey}\0${stats.mtimeMs}\0${stats.ctimeMs}\0${stats.size}\0${stats.ino}`
  return { signature, stats, ...(contentText !== undefined ? { contentText } : {}) }
}
