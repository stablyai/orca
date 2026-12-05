import { access } from 'node:fs/promises'
import * as path from 'node:path'
import { iterateNulDelimitedFields } from '../../../../shared/git/commands/nul-delimited-fields'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { ownRetainedString } from '../../../../shared/text/own-retained-string'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { resolveGitCommonDir, resolveGitDir } from '../resolve-git-dir'
import { isAbsoluteConfigPath, type GitConfigEnvironment } from './stamped-git-config-environment'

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
  systemFiles: ReadonlyMap<string, string>
  hasConditionalInclude: boolean
  hasSystemConditionalInclude: boolean
  hasWorktreeOrigin: boolean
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

/** Each record is scope, origin and key/value. Pre-2.26 Git omits scope. */
export function parseStampedGitConfigList(
  stdout: string,
  locations: { hostWorktreePath: string; gitDir: string },
  scoped: boolean,
  home: string
): ParsedGitConfigList | null {
  if (stdout !== '' && !stdout.endsWith('\0')) {
    return null
  }
  const values = new Map<StampedGitConfigKey, string>()
  const inputFiles = new Map<string, string>()
  const systemFiles = new Map<string, string>()
  const worktreeConfigKey = configFileKey(path.join(locations.gitDir, 'config.worktree'))
  let hasConditionalInclude = false
  let hasSystemConditionalInclude = false
  let hasWorktreeOrigin = false
  let hasNonFileOrigin = false
  // Strip Git's terminator so the iterator emits exactly the fields in each record.
  const fields = iterateNulDelimitedFields(stdout.slice(0, -1))
  let previousOrigin: string | undefined
  let originFile: string | undefined
  let originKey: string | undefined
  let absoluteOrigin = false
  for (const first of stdout === '' ? [] : fields) {
    const scope = scoped ? first : null
    const origin: string | undefined = scoped ? fields.next().value : first
    const field: string | undefined = fields.next().value
    if ((scope !== null && !/^[a-z][a-z0-9_-]*$/i.test(scope)) || !origin || !field) {
      return null
    }
    if (origin !== previousOrigin) {
      if (
        !/^(?:file|blob|standard input|submodule-blob|command line):/.test(origin) ||
        origin === 'file:'
      ) {
        return null
      }
      const file = origin.startsWith('file:') ? origin.slice('file:'.length) : undefined
      originFile = file === undefined ? undefined : path.resolve(locations.hostWorktreePath, file)
      originKey = originFile === undefined ? undefined : configFileKey(originFile)
      absoluteOrigin =
        file !== undefined && isAbsoluteConfigPath(file, process.platform === 'win32')
      previousOrigin = origin
    }
    if (!originFile) {
      hasNonFileOrigin = true
    }
    const newline = field.indexOf('\n')
    const rawKey = newline === -1 ? field : field.slice(0, newline)
    // Git permits a leading dot in section names and arbitrary punctuation in subsections.
    if (!/^[a-z0-9.-][a-z0-9-]*(?:\.[^\n]*)?\.[a-z][a-z0-9-]*$/i.test(rawKey)) {
      return null
    }
    const rawValue = newline === -1 ? 'true' : field.slice(newline + 1)
    if (rawKey.startsWith('includeif.')) {
      hasConditionalInclude = true
      hasSystemConditionalInclude ||= scope === 'system'
    }
    const retainedKey = RETAINED_CONFIG_KEYS.get(rawKey)
    if (retainedKey !== undefined) {
      // Detach slices so cached config maps do not pin the full `git config --list -z` stdout.
      values.set(retainedKey, ownRetainedString(rawValue))
    }
    hasWorktreeOrigin ||= scope === 'worktree' || originKey === worktreeConfigKey
    if (originKey !== undefined && originFile !== undefined) {
      if (!inputFiles.has(originKey)) {
        inputFiles.set(originKey, ownRetainedString(originFile))
      }
      if (scope === 'system' && absoluteOrigin && !systemFiles.has(originKey)) {
        systemFiles.set(originKey, inputFiles.get(originKey)!)
      }
    }
    // Include targets may be empty or missing now and filled in later.
    const isConditionalIncludePath = rawKey.startsWith('includeif.') && rawKey.endsWith('.path')
    if (rawKey === 'include.path' || isConditionalIncludePath) {
      const target = ownRetainedString(
        resolveGitConfigPath(
          rawValue,
          originFile ? path.dirname(originFile) : locations.hostWorktreePath,
          home
        )
      )
      const targetKey = configFileKey(target)
      if (!inputFiles.has(targetKey)) {
        inputFiles.set(targetKey, target)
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
    inputFiles: [...inputFiles.values()],
    systemFiles,
    hasConditionalInclude,
    hasSystemConditionalInclude,
    hasWorktreeOrigin,
    hasNonFileOrigin
  }
}

function resolveGitConfigPath(value: string, baseDirectory: string, home: string): string {
  if (value.startsWith('~/')) {
    return path.join(home, value.slice(2))
  }
  return path.resolve(baseDirectory, value)
}

export function buildStampedGitConfig(
  values: ReadonlyMap<StampedGitConfigKey, string>,
  files: readonly string[],
  locations: Pick<ConfigLocations, 'commonDir' | 'hostWorktreePath'>,
  { home, xdgConfigHome, appData }: Pick<GitConfigEnvironment, 'home' | 'xdgConfigHome' | 'appData'>
): {
  values: ReadonlyMap<StampedGitConfigKey, string>
  files: readonly string[]
  attributeFiles: readonly string[]
} {
  const configured = values.get('core.attributesfile')
  return {
    values,
    files,
    attributeFiles: [
      path.join(locations.commonDir, 'info', 'attributes'),
      ...(configured
        ? [resolveGitConfigPath(configured, locations.hostWorktreePath, home)]
        : [
            path.join(xdgConfigHome, 'git', 'attributes'),
            ...(appData ? [path.join(appData, 'Git', 'attributes')] : [])
          ])
    ]
  }
}

export function isWithinDirectory(filePath: string, directory: string): boolean {
  const relative = path.relative(configFileKey(directory), configFileKey(filePath))
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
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
