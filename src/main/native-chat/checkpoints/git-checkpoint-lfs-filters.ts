import {
  buildCheckpointEnv,
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'

const LFS_COMMAND_PATTERN = /\bgit[\s-]+lfs\b/i
const SAFE_GIT_FILTER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/
const UNSAFE_GIT_CONFIG_SUBSECTION_RE = /[=\p{Cc}]/u
const DEFAULT_CHUNK_MAX_BYTES = 16 * 1024
const LIVE_INDEX_ATTRS_MAX_BUFFER = 4 * 1024 * 1024

/** Strict allowlist for untrusted `.gitattributes` filter values inferred during fallback restore. */
export const isSafeGitFilterName = (name: string): boolean => SAFE_GIT_FILTER_NAME_RE.test(name)

/** True when `name` is a non-empty Git config subsection safe against `=` and control-character injection. */
export const isValidLfsFilterName = (name: string): boolean =>
  name.length > 0 && !UNSAFE_GIT_CONFIG_SUBSECTION_RE.test(name)

export function isGitAttributesPath(relPath: string): boolean {
  return relPath === '.gitattributes' || relPath.endsWith('/.gitattributes')
}

export function isCaseVariantGitAttributesPath(relPath: string): boolean {
  const lower = relPath.toLowerCase()
  return lower === '.gitattributes' || lower.endsWith('/.gitattributes')
}

export function collectNestedGitAttributesPaths(paths: readonly string[]): string[] {
  const dirs = new Set<string>()
  for (const file of paths) {
    let slash = file.indexOf('/')
    while (slash !== -1) {
      dirs.add(`${file.slice(0, slash + 1)}.gitattributes`)
      slash = file.indexOf('/', slash + 1)
    }
  }
  return [...dirs]
}

export type LfsFilterConfig = {
  lfsFilters: string[]
  nonLfsFilters: Set<string>
  declaredFilters: Set<string>
}

/** Partition configured `filter.<name>.(clean|process|smudge|required)` entries into LFS, non-LFS, and declared names. */
export function parseLfsFilterConfig(configStdout: string): LfsFilterConfig {
  const lfsNames = new Set<string>()
  const nonLfsFilters = new Set<string>()
  const declaredFilters = new Set<string>()
  for (const record of configStdout.split('\0')) {
    const newline = record.indexOf('\n')
    const key = newline === -1 ? record : record.slice(0, newline)
    const value = newline === -1 ? '' : record.slice(newline + 1).trim()
    const match = /^filter\.(.+)\.(clean|process|smudge|required)$/.exec(key)
    if (!match?.[1]) {
      continue
    }
    declaredFilters.add(match[1])
    if (match[2] === 'required' || !value) {
      continue
    }
    if (match[1] === 'lfs' || LFS_COMMAND_PATTERN.test(value)) {
      lfsNames.add(match[1])
      nonLfsFilters.delete(match[1])
    } else if (!lfsNames.has(match[1])) {
      nonLfsFilters.add(match[1])
    }
  }
  return { lfsFilters: [...lfsNames], nonLfsFilters, declaredFilters }
}

/** Extract configured filter names for `lfs` or any custom filter whose clean/process/smudge command invokes Git LFS. */
export function listLfsFilterNames(configStdout: string): string[] {
  return parseLfsFilterConfig(configStdout).lfsFilters
}

export async function readLfsFilterConfig(target: CheckpointGitTarget): Promise<LfsFilterConfig> {
  const config = await runCheckpointGit(
    target,
    ['config', '--null', '--get-regexp', '^filter\\..*\\.(clean|process|smudge|required)$'],
    { allowNonZeroExit: true }
  )
  return parseLfsFilterConfig(config.stdout)
}

export async function readLfsFilterNames(target: CheckpointGitTarget): Promise<string[]> {
  return (await readLfsFilterConfig(target)).lfsFilters
}

export function disableLfsFilterConfigArgs(filterNames: readonly string[]): string[] {
  const args: string[] = []
  for (const name of filterNames) {
    // Reject only empty names, `=`, or control chars so valid configured names (e.g. `custom+lfs`, `_lfs`) stay disabled without allowing `-c` key injection.
    if (!isValidLfsFilterName(name)) {
      continue
    }
    for (const entry of ['clean=', 'smudge=', 'process=', 'required=false']) {
      args.push('-c', `filter.${name}.${entry}`)
    }
  }
  return args
}

/** Split pathspec CLI arguments into byte-bounded chunks to stay well under Windows' 32 KiB CreateProcess limit. */
export function chunkPathspecs(
  pathspecs: readonly string[],
  maxBytes = DEFAULT_CHUNK_MAX_BYTES
): string[][] {
  const chunks: string[][] = []
  let current: string[] = []
  let bytes = 0
  for (const item of pathspecs) {
    const itemBytes = Buffer.byteLength(item) + 4
    if (current.length > 0 && bytes + itemBytes > maxBytes) {
      chunks.push(current)
      current = []
      bytes = 0
    }
    current.push(item)
    bytes += itemBytes
  }
  if (current.length > 0) {
    chunks.push(current)
  }
  return chunks
}

export async function readFilterAttributeValues(
  target: CheckpointGitTarget,
  paths: readonly string[],
  options: { cached?: boolean; env?: NodeJS.ProcessEnv; gitArgs?: readonly string[] } = {}
): Promise<{ filePath: string; value: string }[]> {
  if (paths.length === 0) {
    return []
  }
  const stdin = `${paths.join('\0')}\0`
  const args = [
    '-c',
    'core.quotepath=false',
    ...(options.gitArgs ?? []),
    'check-attr',
    ...(options.cached ? ['--cached'] : []),
    'filter',
    '-z',
    '--stdin'
  ]
  const result = await runCheckpointGit(target, args, {
    stdin,
    ...(options.env ? { env: options.env } : {}),
    maxBuffer: Math.max(Buffer.byteLength(stdin) * 2 + paths.length * 64, 65_536)
  })
  const pairs: { filePath: string; value: string }[] = []
  const fields = result.stdout.split('\0')
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const filePath = fields[i]!
    if (filePath) {
      pairs.push({ filePath, value: fields[i + 2]! })
    }
  }
  return pairs
}

/** Return the subset of `paths` that match any configured LFS filter in `.gitattributes` (working tree or cached index). */
export async function listLfsFilteredPaths(
  target: CheckpointGitTarget,
  paths: readonly string[],
  filterNames: readonly string[],
  options: { cached?: boolean; env?: NodeJS.ProcessEnv; gitArgs?: readonly string[] } = {}
): Promise<Set<string>> {
  const matched = new Set<string>()
  if (paths.length === 0 || filterNames.length === 0) {
    return matched
  }
  const filterSet = new Set(filterNames)
  for (const { filePath, value } of await readFilterAttributeValues(target, paths, options)) {
    if (filterSet.has(value)) {
      matched.add(filePath)
    }
  }
  return matched
}

/** Exclude paths that carried an LFS filter in the checkpoint index (unioning extra core.attributesFile rules when supplied). */
export async function filterNonLfsCheckpointPaths(
  topTarget: CheckpointGitTarget,
  paths: readonly string[],
  lfsFilters: readonly string[],
  scratchEnv: NodeJS.ProcessEnv,
  extraGitArgs?: readonly string[],
  exemptExtraPaths?: ReadonlySet<string>
): Promise<string[]> {
  if (paths.length === 0 || lfsFilters.length === 0) {
    return [...paths]
  }
  const [cachedLfs, extraCachedLfs] = await Promise.all([
    listLfsFilteredPaths(topTarget, paths, lfsFilters, {
      cached: true,
      env: scratchEnv
    }),
    extraGitArgs && extraGitArgs.length > 0
      ? listLfsFilteredPaths(topTarget, paths, lfsFilters, {
          cached: true,
          env: scratchEnv,
          gitArgs: extraGitArgs
        })
      : Promise.resolve(new Set<string>())
  ])
  for (const entry of extraCachedLfs) {
    if (!exemptExtraPaths?.has(entry)) {
      cachedLfs.add(entry)
    }
  }
  return paths.filter((entry) => isGitAttributesPath(entry) || !cachedLfs.has(entry))
}

/** Return the union of paths matching LFS filters under worktree/scratch attributes and pre-restore live attributes. */
export async function listUnionLfsFilteredPaths(input: {
  target: CheckpointGitTarget
  paths: readonly string[]
  lfsFilters: readonly string[]
  env: NodeJS.ProcessEnv
  liveAttrsEnv?: NodeJS.ProcessEnv
  liveAttrsGitArgs?: readonly string[]
  syncLiveAttributes?: (attrPaths: readonly string[]) => Promise<void>
}): Promise<Set<string>> {
  if (input.paths.length === 0 || input.lfsFilters.length === 0) {
    return new Set()
  }
  if (input.liveAttrsEnv && input.syncLiveAttributes) {
    const nestedAttrs = collectNestedGitAttributesPaths(input.paths)
    if (nestedAttrs.length > 0) {
      await input.syncLiveAttributes(nestedAttrs)
    }
  }
  const [worktreeLfs, liveLfs] = await Promise.all([
    listLfsFilteredPaths(input.target, input.paths, input.lfsFilters, { env: input.env }),
    input.liveAttrsEnv
      ? listLfsFilteredPaths(input.target, input.paths, input.lfsFilters, {
          cached: true,
          env: input.liveAttrsEnv,
          ...(input.liveAttrsGitArgs && input.liveAttrsGitArgs.length > 0
            ? { gitArgs: input.liveAttrsGitArgs }
            : {})
        })
      : Promise.resolve(new Set<string>())
  ])
  for (const file of liveLfs) {
    worktreeLfs.add(file)
  }
  return worktreeLfs
}

/** Read regular-file `.gitattributes` entries from the real repo index for ancestors of and paths within `cwdPrefix`. */
export async function readLiveIndexGitAttributes(
  topTarget: CheckpointGitTarget,
  cwdPrefix: string,
  ancestors: ReadonlySet<string>,
  longPaths: readonly string[] = []
): Promise<{ indexInfoRecords: string[]; attrPaths: string[] }> {
  const lsResult = await runCheckpointGit(
    topTarget,
    [
      ...CHECKPOINT_INDEX_CONFIG,
      ...longPaths,
      '-c',
      'advice.sparseIndexExpanded=false',
      'ls-files',
      '-s',
      '-z',
      '--',
      '.gitattributes',
      '*/.gitattributes'
    ],
    {
      env: buildCheckpointEnv({
        GIT_OPTIONAL_LOCKS: '0',
        GIT_LITERAL_PATHSPECS: '0',
        GIT_GLOB_PATHSPECS: '0',
        GIT_NOGLOB_PATHSPECS: '0',
        GIT_ICASE_PATHSPECS: '0'
      }),
      allowNonZeroExit: true,
      maxBuffer: LIVE_INDEX_ATTRS_MAX_BUFFER
    }
  )
  if (lsResult.exitCode !== 0) {
    throw new Error(
      lsResult.stderr.trim() || 'Could not inspect live index .gitattributes during restore.'
    )
  }
  const indexInfoRecords: string[] = []
  const seenPaths = new Set<string>()
  for (const record of lsResult.stdout.split('\0')) {
    if (!record) {
      continue
    }
    const tab = record.indexOf('\t')
    if (tab === -1) {
      continue
    }
    const [mode = '', oid = '', stage = ''] = record.slice(0, tab).split(' ')
    const relPath = record.slice(tab + 1)
    if (!ancestors.has(relPath) && !relPath.startsWith(cwdPrefix)) {
      continue
    }
    if (relPath.includes('\uFFFD')) {
      throw new Error('Cannot inspect live index .gitattributes with non-UTF-8 path names.')
    }
    if (
      (mode !== '100644' && mode !== '100755') ||
      !/^[0-9a-f]{40,64}$/.test(oid) ||
      (stage !== '0' && stage !== '1' && stage !== '2' && stage !== '3') ||
      !isGitAttributesPath(relPath)
    ) {
      continue
    }
    indexInfoRecords.push(
      stage === '0' ? `${mode} ${oid}\t${relPath}` : `${mode} ${oid} ${stage}\t${relPath}`
    )
    seenPaths.add(relPath)
  }
  return { indexInfoRecords, attrPaths: [...seenPaths] }
}
