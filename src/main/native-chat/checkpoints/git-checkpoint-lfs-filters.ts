import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'

const LFS_COMMAND_PATTERN = /\bgit[\s-]+lfs\b/i
const DEFAULT_CHUNK_MAX_BYTES = 16 * 1024

export function isGitAttributesPath(relPath: string): boolean {
  return relPath === '.gitattributes' || relPath.endsWith('/.gitattributes')
}

export function isCaseVariantGitAttributesPath(relPath: string): boolean {
  const lower = relPath.toLowerCase()
  return lower === '.gitattributes' || lower.endsWith('/.gitattributes')
}

/** Extract configured filter names for `lfs` or any custom filter whose clean/process command invokes Git LFS. */
export function listLfsFilterNames(configStdout: string): string[] {
  const names = new Set<string>()
  for (const record of configStdout.split('\0')) {
    if (!record) {
      continue
    }
    const newline = record.indexOf('\n')
    if (newline === -1) {
      continue
    }
    const key = record.slice(0, newline)
    const value = record.slice(newline + 1).trim()
    if (!value) {
      continue
    }
    const match = /^filter\.(.+)\.(clean|process)$/.exec(key)
    if (match?.[1] && (match[1] === 'lfs' || LFS_COMMAND_PATTERN.test(value))) {
      names.add(match[1])
    }
  }
  return [...names]
}

export async function readLfsFilterNames(target: CheckpointGitTarget): Promise<string[]> {
  const config = await runCheckpointGit(
    target,
    ['config', '--null', '--get-regexp', '^filter\\..*\\.(clean|process)$'],
    { allowNonZeroExit: true }
  )
  return listLfsFilterNames(config.stdout)
}

export function disableLfsFilterConfigArgs(filterNames: readonly string[]): string[] {
  const args: string[] = []
  for (const name of filterNames) {
    args.push(
      '-c',
      `filter.${name}.clean=`,
      '-c',
      `filter.${name}.smudge=`,
      '-c',
      `filter.${name}.process=`,
      '-c',
      `filter.${name}.required=false`
    )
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

/** Return the subset of `paths` that match any configured LFS filter in `.gitattributes` (working tree or cached index). */
export async function listLfsFilteredPaths(
  target: CheckpointGitTarget,
  paths: readonly string[],
  filterNames: readonly string[],
  options: { cached?: boolean; env?: NodeJS.ProcessEnv } = {}
): Promise<Set<string>> {
  const matched = new Set<string>()
  if (paths.length === 0 || filterNames.length === 0) {
    return matched
  }
  const filterSet = new Set(filterNames)
  const stdin = `${paths.join('\0')}\0`
  const args = [
    '-c',
    'core.quotepath=false',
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
  const fields = result.stdout.split('\0')
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const filePath = fields[i]!
    const value = fields[i + 2]!
    if (filePath && filterSet.has(value)) {
      matched.add(filePath)
    }
  }
  return matched
}

/** Exclude paths that carried an LFS filter in the checkpoint index so live `.gitattributes` edits cannot turn rewind into a no-op. */
export async function filterNonLfsCheckpointPaths(
  topTarget: CheckpointGitTarget,
  paths: readonly string[],
  lfsFilters: readonly string[],
  scratchEnv: NodeJS.ProcessEnv
): Promise<string[]> {
  if (paths.length === 0 || lfsFilters.length === 0) {
    return [...paths]
  }
  const cachedLfs = await listLfsFilteredPaths(topTarget, paths, lfsFilters, {
    cached: true,
    env: scratchEnv
  })
  return paths.filter((entry) => isGitAttributesPath(entry) || !cachedLfs.has(entry))
}
