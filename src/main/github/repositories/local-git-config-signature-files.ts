import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { findEnclosingGitDir } from '../../git/source-control/resolve-git-dir'
import { gitHomeDirectories } from '../../git/source-control/input-stamps/stamped-git-config-parser'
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
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export function hasUnsignableGitConfigEnv(): boolean {
  const count = process.env.GIT_CONFIG_COUNT
  if (count !== undefined && count !== '' && count !== '0') {
    return true
  }
  return Boolean(process.env.GIT_CONFIG_PARAMETERS)
}

export function gitConfigEnvSignatureKey(): string {
  const env = process.env
  return JSON.stringify([
    env.GIT_CONFIG_NOSYSTEM ?? '',
    env.GIT_CONFIG_SYSTEM ?? '',
    env.GIT_CONFIG_GLOBAL ?? '',
    env.HOME ?? '',
    env.XDG_CONFIG_HOME ?? '',
    env.HOMEDRIVE ?? '',
    env.HOMEPATH ?? '',
    env.PROGRAMDATA ?? ''
  ])
}

export function resolveGitHomeConfigPath(includePath: string, baseDir: string): string {
  const { home } = gitHomeDirectories()
  if (includePath === '~') {
    return home
  }
  if (includePath.startsWith('~/')) {
    return join(home, includePath.slice(2))
  }
  if (isAbsolute(includePath)) {
    return includePath
  }
  return resolve(baseDir, includePath)
}

export async function resolveEffectiveLocalGitConfigRoots(
  repoPath: string
): Promise<LocalGitConfigRoots | null> {
  if (hasUnsignableGitConfigEnv()) {
    return null
  }
  const located = await findEnclosingGitDir(repoPath, {})
  if (!located) {
    return null
  }
  const { worktreeRoot, gitDir, commonDir } = located
  const { home, xdgConfigHome } = gitHomeDirectories()
  const globalPaths =
    process.env.GIT_CONFIG_GLOBAL !== undefined
      ? process.env.GIT_CONFIG_GLOBAL
        ? [resolve(worktreeRoot, process.env.GIT_CONFIG_GLOBAL)]
        : []
      : [join(xdgConfigHome, 'git', 'config'), join(home, '.gitconfig')]

  const systemPaths: string[] = []
  if (!process.env.GIT_CONFIG_NOSYSTEM) {
    if (process.env.GIT_CONFIG_SYSTEM !== undefined) {
      if (process.env.GIT_CONFIG_SYSTEM) {
        systemPaths.push(resolve(worktreeRoot, process.env.GIT_CONFIG_SYSTEM))
      }
    } else if (process.platform === 'win32') {
      if (process.env.PROGRAMDATA) {
        systemPaths.push(join(process.env.PROGRAMDATA, 'Git', 'config'))
      }
    } else {
      systemPaths.push('/etc/gitconfig', '/usr/local/etc/gitconfig', '/opt/homebrew/etc/gitconfig')
    }
  }

  return {
    headPath: join(gitDir, 'HEAD'),
    configPaths: [
      join(commonDir, 'config'),
      join(gitDir, 'config.worktree'),
      ...globalPaths,
      ...systemPaths
    ],
    envSignature: gitConfigEnvSignatureKey()
  }
}

/** Stat a config file with racy-write protection: recent writes hash small files or fail unsignable. */
export async function readConfigFileSignatureEntry(
  configPath: string
): Promise<{ signature: string; stats: ConfigFileStats | null }> {
  let fileStat
  try {
    fileStat = await stat(configPath)
  } catch (error) {
    if (isMissingEntryError(error)) {
      return { signature: `${configPath}\0missing`, stats: null }
    }
    throw error
  }
  const ino =
    typeof fileStat.ino === 'number' && Number.isFinite(fileStat.ino) && fileStat.ino !== 0
      ? String(fileStat.ino)
      : '-'
  const newestMs = Math.max(fileStat.mtimeMs, fileStat.ctimeMs)
  const ageMs = Date.now() - newestMs
  let contentHash: string | undefined
  if (ageMs < DIFF_STAMP_RACY_WRITE_MARGIN_MS || newestMs > Date.now()) {
    if (fileStat.size > MAX_RACY_CONFIG_HASH_BYTES) {
      throw new Error('Recent large config file cannot be proven unchanged')
    }
    try {
      const raw = await readFile(configPath)
      contentHash = createHash('sha256').update(raw).digest('hex')
    } catch (error) {
      if (isMissingEntryError(error)) {
        return { signature: `${configPath}\0missing`, stats: null }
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
    ? `${configPath}\0${stats.mtimeMs}\0${stats.ctimeMs}\0${stats.size}\0${stats.ino}\0${contentHash}`
    : `${configPath}\0${stats.mtimeMs}\0${stats.ctimeMs}\0${stats.size}\0${stats.ino}`
  return { signature, stats }
}
