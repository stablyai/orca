import { homedir } from 'node:os'
import * as path from 'node:path'
import { iterateNulDelimitedFields } from '../../../../shared/git/commands/nul-delimited-fields'
import { ownRetainedString } from '../../../../shared/text/own-retained-string'

// Only keys callers inspect are retained; heavy repos can carry tens of thousands of branch.* entries.
export type StampedGitConfigKey =
  | 'attr.tree'
  | 'core.attributesfile'
  | 'status.showuntrackedfiles'
  | 'core.untrackedcache'
  | 'feature.manyfiles'

const RETAINED_CONFIG_KEYS: ReadonlyMap<string, StampedGitConfigKey> = new Map([
  ['attr.tree', 'attr.tree'],
  ['core.attributesfile', 'core.attributesfile'],
  ['status.showuntrackedfiles', 'status.showuntrackedfiles'],
  ['core.untrackedcache', 'core.untrackedcache'],
  ['feature.manyfiles', 'feature.manyfiles']
])

export type ParsedGitConfigList = {
  values: Map<StampedGitConfigKey, string>
  inputFiles: string[]
  originFiles: ReadonlySet<string>
  includeTargets: ReadonlySet<string>
  hasConditionalInclude: boolean
  hasNonFileOrigin: boolean
}

/** Parse `--list --show-origin -z` (`<origin>\0<key>\n<value>\0`) into values and every file that feeds them. */
export function parseStampedGitConfigList(
  stdout: string,
  locations: { hostWorktreePath: string; gitDir: string }
): ParsedGitConfigList {
  const values = new Map<StampedGitConfigKey, string>()
  const inputFiles = new Set<string>()
  const originFiles = new Set<string>()
  const includeTargets = new Set<string>()
  let hasConditionalInclude = false
  let hasNonFileOrigin = false
  let origin: string | null = null
  for (const field of iterateNulDelimitedFields(stdout)) {
    if (origin === null) {
      origin = field
      continue
    }
    // Repository files print relative to the worktree.
    const originFile = origin.startsWith('file:')
      ? path.resolve(locations.hostWorktreePath, origin.slice('file:'.length))
      : null
    if (!originFile) {
      hasNonFileOrigin = true
    }
    origin = null
    const newline = field.indexOf('\n')
    const rawKey = newline === -1 ? field : field.slice(0, newline)
    const rawValue = newline === -1 ? 'true' : field.slice(newline + 1)
    if (rawKey.startsWith('includeif.')) {
      hasConditionalInclude = true
    }
    const retainedKey = RETAINED_CONFIG_KEYS.get(rawKey)
    if (retainedKey !== undefined) {
      // Detach slices so cached config maps do not pin the full `git config --list -z` stdout.
      values.set(retainedKey, ownRetainedString(rawValue))
    }
    // Every field repeats its origin; copy each file path once.
    if (originFile && !inputFiles.has(originFile)) {
      const owned = ownRetainedString(originFile)
      inputFiles.add(owned)
      originFiles.add(owned)
    }
    // Include targets may be empty or missing now and filled in later.
    if (
      rawKey === 'include.path' ||
      (rawKey.startsWith('includeif.') && rawKey.endsWith('.path'))
    ) {
      const target = ownRetainedString(
        resolveGitConfigPath(
          rawValue,
          originFile ? path.dirname(originFile) : locations.hostWorktreePath
        )
      )
      inputFiles.add(target)
      includeTargets.add(target)
    }
    // onbranch: conditions switch with the checked-out branch.
    if (rawKey.startsWith('includeif.') && rawKey.toLowerCase().includes('.onbranch:')) {
      inputFiles.add(path.join(locations.gitDir, 'HEAD'))
    }
  }
  return {
    values,
    inputFiles: [...inputFiles],
    originFiles,
    includeTargets,
    hasConditionalInclude,
    hasNonFileOrigin
  }
}

export function resolveGitConfigPath(value: string, baseDirectory: string): string {
  if (value.startsWith('~/')) {
    return path.join(gitHomeDirectories().home, value.slice(2))
  }
  return path.resolve(baseDirectory, value)
}

export type ConfigLocations = {
  hostWorktreePath: string
  gitDir: string
  commonDir: string
  candidates: string[]
}

export function buildStampedGitConfig(
  values: ReadonlyMap<StampedGitConfigKey, string>,
  files: readonly string[],
  locations: Pick<ConfigLocations, 'commonDir' | 'hostWorktreePath'>
): {
  values: ReadonlyMap<StampedGitConfigKey, string>
  files: readonly string[]
  attributeFiles: readonly string[]
} {
  return {
    values,
    files,
    attributeFiles: [
      path.join(locations.commonDir, 'info', 'attributes'),
      globalAttributesFile(values.get('core.attributesfile'), locations.hostWorktreePath)
    ]
  }
}

export function isWithinDirectory(filePath: string, directory: string): boolean {
  const relative = path.relative(directory, filePath)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export function repoConfigCacheKey(commonDir: string): string {
  return [
    commonDir,
    process.env.GIT_CONFIG_NOSYSTEM ?? '',
    process.env.GIT_CONFIG_SYSTEM ?? '',
    process.env.GIT_CONFIG_GLOBAL ?? ''
  ].join('\0')
}

export function globalAttributesFile(
  configured: string | undefined,
  hostWorktreePath: string
): string {
  if (configured) {
    return resolveGitConfigPath(configured, hostWorktreePath)
  }
  return path.join(gitHomeDirectories().xdgConfigHome, 'git', 'attributes')
}

/** Git's own HOME resolution, including Windows' HOMEDRIVE/HOMEPATH before USERPROFILE. */
export function gitHomeDirectories(): { home: string; xdgConfigHome: string } {
  const env = process.env
  const windowsHome =
    process.platform === 'win32' && env.HOMEDRIVE && env.HOMEPATH
      ? path.join(env.HOMEDRIVE, env.HOMEPATH)
      : undefined
  const home = env.HOME || windowsHome || homedir()
  return { home, xdgConfigHome: env.XDG_CONFIG_HOME || path.join(home, '.config') }
}
