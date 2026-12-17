import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { iterateNulDelimitedFields } from '../../../../shared/git/commands/nul-delimited-fields'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { ownRetainedString } from '../../../../shared/text/own-retained-string'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { resolveGitCommonDir, resolveGitDir } from '../resolve-git-dir'

// Only keys callers inspect are retained; heavy repos can carry tens of thousands of branch.* entries.
export type StampedGitConfigKey =
  | 'attr.tree'
  | 'core.attributesfile'
  | 'status.showuntrackedfiles'
  | 'core.untrackedcache'
  | 'feature.manyfiles'
  | 'core.autocrlf'
  | 'core.eol'
  | 'lfs.storage'

const RETAINED_CONFIG_KEYS: ReadonlyMap<string, StampedGitConfigKey> = new Map([
  ['attr.tree', 'attr.tree'],
  ['core.attributesfile', 'core.attributesfile'],
  ['status.showuntrackedfiles', 'status.showuntrackedfiles'],
  ['core.untrackedcache', 'core.untrackedcache'],
  ['feature.manyfiles', 'feature.manyfiles'],
  ['core.autocrlf', 'core.autocrlf'],
  ['core.eol', 'core.eol'],
  ['lfs.storage', 'lfs.storage']
])

export type ParsedGitConfigList = {
  values: Map<StampedGitConfigKey, string>
  diffTextconvDrivers: Set<string>
  /** Filter drivers whose checkout runs a smudge or process command. */
  checkoutFilterDrivers: Set<string>
  inputFiles: string[]
  originFiles: ReadonlySet<string>
  conditionalIncludeTargets: ReadonlySet<string>
  hasConditionalInclude: boolean
  hasNonFileOrigin: boolean
}

export type ConfigLocations = {
  hostWorktreePath: string
  gitDir: string
  commonDir: string
}

export function configFileKey(filePath: string): string {
  return process.platform === 'win32' ? path.normalize(filePath).toLowerCase() : filePath
}

export function dedupeConfigFiles(files: readonly string[]): string[] {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const file of files) {
    const key = configFileKey(file)
    if (!seen.has(key)) {
      seen.add(key)
      unique.push(file)
    }
  }
  return unique
}

export function hasRelativeConfigEnvOverride(): boolean {
  const globalOverride = process.env.GIT_CONFIG_GLOBAL
  const systemOverride = process.env.GIT_CONFIG_SYSTEM
  return (
    (Boolean(globalOverride) && !path.isAbsolute(globalOverride!)) ||
    (Boolean(systemOverride) && !path.isAbsolute(systemOverride!))
  )
}

/** Parse `--list --show-origin -z` (`<origin>\0<key>\n<value>\0`) into values and every file that feeds them. */
export function parseStampedGitConfigList(
  stdout: string,
  locations: { hostWorktreePath: string; gitDir: string }
): ParsedGitConfigList {
  const values = new Map<StampedGitConfigKey, string>()
  const diffTextconvDrivers = new Set<string>()
  const filterSmudgeDrivers = new Set<string>()
  const filterProcessDrivers = new Set<string>()
  const inputFiles = new Map<string, string>()
  const originKeys = new Set<string>()
  const originFiles = new Set<string>()
  const conditionalIncludeTargets = new Set<string>()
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
    const implicitValue = rawKey === 'lfs.storage' ? '' : 'true'
    const rawValue = newline === -1 ? implicitValue : field.slice(newline + 1)
    if (rawKey.startsWith('includeif.')) {
      hasConditionalInclude = true
    }
    const retainedKey = RETAINED_CONFIG_KEYS.get(rawKey)
    if (retainedKey !== undefined) {
      // Detach slices so cached config maps do not pin the full `git config --list -z` stdout.
      values.set(retainedKey, ownRetainedString(rawValue))
    } else if (
      rawKey.startsWith('diff.') &&
      rawKey.endsWith('.textconv') &&
      rawKey.length > 'diff..textconv'.length
    ) {
      // Subsection names are case-sensitive in Git; bare valueless keys are not valid textconv strings.
      const driver = ownRetainedString(rawKey.slice('diff.'.length, -'.textconv'.length))
      if (newline !== -1 && rawValue.trim() !== '') {
        diffTextconvDrivers.add(driver)
      } else {
        diffTextconvDrivers.delete(driver)
      }
    } else if (
      rawKey.startsWith('filter.') &&
      (rawKey.endsWith('.smudge') || rawKey.endsWith('.process')) &&
      rawKey.length > 'filter..smudge'.length
    ) {
      // Only the checkout half (smudge/process) changes what the working tree holds; `clean` does not.
      const suffix = rawKey.endsWith('.smudge') ? '.smudge' : '.process'
      const driver = ownRetainedString(rawKey.slice('filter.'.length, -suffix.length))
      const drivers = suffix === '.smudge' ? filterSmudgeDrivers : filterProcessDrivers
      if (newline !== -1 && rawValue.trim() !== '') {
        drivers.add(driver)
      } else {
        drivers.delete(driver)
      }
    }
    // Every field repeats its origin; track origin files independently so include targets still record as origins.
    if (originFile) {
      const originKey = configFileKey(originFile)
      if (!originKeys.has(originKey)) {
        originKeys.add(originKey)
        const owned = ownRetainedString(originFile)
        originFiles.add(owned)
        if (!inputFiles.has(originKey)) {
          inputFiles.set(originKey, owned)
        }
      }
    }
    // Include targets may be empty or missing now and filled in later.
    const isConditionalIncludePath = rawKey.startsWith('includeif.') && rawKey.endsWith('.path')
    if (rawKey === 'include.path' || isConditionalIncludePath) {
      const target = ownRetainedString(
        resolveGitConfigPath(
          rawValue,
          originFile ? path.dirname(originFile) : locations.hostWorktreePath
        )
      )
      const targetKey = configFileKey(target)
      if (!inputFiles.has(targetKey)) {
        inputFiles.set(targetKey, target)
      }
      if (isConditionalIncludePath) {
        conditionalIncludeTargets.add(targetKey)
      }
    }
    // onbranch: conditions switch with the checked-out branch.
    if (rawKey.startsWith('includeif.') && rawKey.toLowerCase().includes('.onbranch:')) {
      const headPath = path.join(locations.gitDir, 'HEAD')
      const headKey = configFileKey(headPath)
      if (!inputFiles.has(headKey)) {
        inputFiles.set(headKey, headPath)
      }
    }
  }
  return {
    values,
    diffTextconvDrivers,
    checkoutFilterDrivers: new Set([...filterSmudgeDrivers, ...filterProcessDrivers]),
    inputFiles: [...inputFiles.values()],
    originFiles,
    conditionalIncludeTargets,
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

export function buildStampedGitConfig(
  values: ReadonlyMap<StampedGitConfigKey, string>,
  diffTextconvDrivers: ReadonlySet<string>,
  checkoutFilterDrivers: ReadonlySet<string>,
  files: readonly string[],
  locations: Pick<ConfigLocations, 'commonDir' | 'hostWorktreePath'>
): {
  values: ReadonlyMap<StampedGitConfigKey, string>
  diffTextconvDrivers: ReadonlySet<string>
  checkoutFilterDrivers: ReadonlySet<string>
  files: readonly string[]
  attributeFiles: readonly string[]
} {
  return {
    values,
    diffTextconvDrivers,
    checkoutFilterDrivers,
    files,
    attributeFiles: [
      path.join(locations.commonDir, 'info', 'attributes'),
      globalAttributesFile(values.get('core.attributesfile'), locations.hostWorktreePath)
    ]
  }
}

export function isWithinDirectory(filePath: string, directory: string): boolean {
  const relative = path.relative(configFileKey(directory), configFileKey(filePath))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export function repoConfigCacheKey(commonDir: string): string {
  return [
    configFileKey(commonDir),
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

export function buildConfigCandidates(
  hostWorktreePath: string,
  gitDir: string,
  commonDir: string,
  discoveredSystemFiles: Iterable<string>
): string[] {
  const { home, xdgConfigHome } = gitHomeDirectories()
  const windowsProgramDataConfig =
    process.platform === 'win32' && process.env.PROGRAMDATA
      ? [path.join(process.env.PROGRAMDATA, 'Git', 'config')]
      : []
  const systemCandidates = process.env.GIT_CONFIG_NOSYSTEM
    ? []
    : process.env.GIT_CONFIG_SYSTEM
      ? [path.resolve(hostWorktreePath, process.env.GIT_CONFIG_SYSTEM)]
      : [...discoveredSystemFiles]
  return dedupeConfigFiles([
    path.join(commonDir, 'config'),
    path.join(gitDir, 'config.worktree'),
    ...(process.env.GIT_CONFIG_GLOBAL
      ? [path.resolve(hostWorktreePath, process.env.GIT_CONFIG_GLOBAL)]
      : [path.join(home, '.gitconfig'), path.join(xdgConfigHome, 'git', 'config')]),
    ...windowsProgramDataConfig,
    ...systemCandidates
  ])
}

export async function resolveConfigLocations(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<ConfigLocations | null> {
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
  if (!hostWorktreePath) {
    return null
  }
  const gitDir = await resolveGitDir(hostWorktreePath, options)
  // A folder inside a repository has no gitdir of its own, so its repo config path is unknown.
  let commonDir: string
  try {
    await access(gitDir)
    commonDir = await resolveGitCommonDir(gitDir)
  } catch {
    return null
  }
  return {
    hostWorktreePath,
    gitDir,
    commonDir
  }
}

export function waitBounded(promise: Promise<unknown>, deadlineMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, deadlineMs)
    timer.unref?.()
    void promise.then(
      () => {
        clearTimeout(timer)
        resolve()
      },
      () => {
        clearTimeout(timer)
        resolve()
      }
    )
  })
}
