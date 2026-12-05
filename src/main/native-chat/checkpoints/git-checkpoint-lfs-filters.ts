import { lstat } from 'node:fs/promises'
import { gitStreamStdout } from '../../git/command-runner/git-stream-stdout'
import {
  CHECKPOINT_INDEX_CONFIG,
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'

const LFS_COMMAND_PATTERN = /\bgit[\s-]+lfs\b/i
const DEFAULT_CHUNK_MAX_BYTES = 16 * 1024

export function isGitAttributesPath(relPath: string): boolean {
  return relPath === '.gitattributes' || relPath.endsWith('/.gitattributes')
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

export type DirtyLfsStagePlan = {
  exclusions: string[]
  rawGitAttributesPaths: string[]
}

/**
 * Git 2.25+ safe discovery of dirty or untracked LFS paths to exclude from `git add`
 * without invoking LFS clean filters or relying on Git 2.43+ `:(attr:)` pathspec magic.
 * Always keeps `.gitattributes` files captured raw so capture and `--cached` restore agree.
 */
export async function listDirtyLfsExclusionsForStage(input: {
  target: CheckpointGitTarget
  topLevel: string
  longPaths: readonly string[]
  lfsFilters: readonly string[]
  env: NodeJS.ProcessEnv
  includeUntracked: boolean
}): Promise<DirtyLfsStagePlan> {
  if (input.lfsFilters.length === 0) {
    return { exclusions: [], rawGitAttributesPaths: [] }
  }
  const wslDistro = checkpointWslDistro(input.target.cwd, input.target.wslDistro)
  const candidates: string[] = []
  let buffer = ''
  const consumeRecord = (record: string) => {
    if (record.length < 4) {
      return
    }
    const xy = record.slice(0, 2)
    if (xy === '??' || xy[1] !== ' ') {
      const relFromTop = record.slice(3)
      if (relFromTop) {
        candidates.push(relFromTop)
      }
    }
  }
  await gitStreamStdout(
    [
      ...CHECKPOINT_INDEX_CONFIG,
      ...input.longPaths,
      '-c',
      'core.autocrlf=false',
      '-c',
      'core.safecrlf=false',
      ...disableLfsFilterConfigArgs(input.lfsFilters),
      'status',
      '--porcelain=v1',
      '-z',
      '--no-renames',
      input.includeUntracked ? '--untracked-files=all' : '--untracked-files=no',
      '--ignore-submodules=dirty',
      '--',
      '.'
    ],
    {
      cwd: input.target.cwd,
      ...(wslDistro ? { wslDistro } : {}),
      ...(input.target.signal ? { signal: input.target.signal } : {}),
      ...(input.target.timeoutMs !== undefined ? { timeoutMs: input.target.timeoutMs } : {}),
      env: input.env,
      admissionTier: 'interactive',
      onStdout: (chunk) => {
        buffer += chunk
        let nul = buffer.indexOf('\0')
        while (nul !== -1) {
          consumeRecord(buffer.slice(0, nul))
          buffer = buffer.slice(nul + 1)
          nul = buffer.indexOf('\0')
        }
        return undefined
      }
    }
  )
  if (buffer.length > 0) {
    consumeRecord(buffer)
  }
  if (candidates.length === 0) {
    return { exclusions: [], rawGitAttributesPaths: [] }
  }
  const lfsPaths = await listLfsFilteredPaths(
    { ...input.target, cwd: input.topLevel },
    candidates,
    input.lfsFilters,
    { env: input.env }
  )
  const exclusions: string[] = []
  const rawGitAttributesPaths: string[] = []
  for (const relFromTop of lfsPaths) {
    const resolved = resolveContainedHostTarget(input.topLevel, relFromTop, input.target.wslDistro)
    if (resolved) {
      const isDir = await lstat(resolved.hostPath)
        .then((info) => info.isDirectory())
        .catch(() => false)
      if (isDir) {
        continue
      }
    }
    exclusions.push(`:(top,exclude,literal)${relFromTop}`)
    if (isGitAttributesPath(relFromTop)) {
      rawGitAttributesPaths.push(relFromTop)
    }
  }
  return { exclusions, rawGitAttributesPaths }
}

/** Stage workspace files while redirecting `lfs.storage`, passing literal exclusions via stdin, and keeping `.gitattributes` raw. */
export async function runCheckpointGitAdd(input: {
  target: CheckpointGitTarget
  longPaths: readonly string[]
  privateLfs: string
  sparseCheckout: boolean
  updateOnly: boolean
  exclusions: readonly string[]
  rawGitAttributesPaths: readonly string[]
  lfsFilters: readonly string[]
  env: NodeJS.ProcessEnv
  terminationBarrier?: boolean
}): Promise<void> {
  const baseArgs = [
    ...CHECKPOINT_INDEX_CONFIG,
    ...input.longPaths,
    '-c',
    'core.autocrlf=false',
    '-c',
    'core.safecrlf=false',
    '-c',
    `lfs.storage=${input.privateLfs}`,
    'add',
    ...(input.sparseCheckout ? ['--sparse'] : []),
    input.updateOnly ? '-u' : '-A'
  ]
  const opts = {
    env: input.env,
    ...(input.terminationBarrier ? { terminationBarrier: true } : {})
  }
  const addArgs =
    input.exclusions.length === 0
      ? [...baseArgs, '--', '.']
      : [...baseArgs, '--pathspec-from-file=-', '--pathspec-file-nul']
  await runCheckpointGit(input.target, addArgs, {
    ...opts,
    ...(input.exclusions.length > 0 ? { stdin: `${['.', ...input.exclusions].join('\0')}\0` } : {})
  })
  if (input.rawGitAttributesPaths.length > 0) {
    // Stage LFS-matched `.gitattributes` raw (filters disabled) so checkpoint index attributes match capture.
    const rawArgs = [
      ...CHECKPOINT_INDEX_CONFIG,
      ...input.longPaths,
      '-c',
      'core.autocrlf=false',
      '-c',
      'core.safecrlf=false',
      ...disableLfsFilterConfigArgs(input.lfsFilters),
      'add',
      ...(input.sparseCheckout ? ['--sparse'] : []),
      input.updateOnly ? '-u' : '-A',
      '--pathspec-from-file=-',
      '--pathspec-file-nul'
    ]
    await runCheckpointGit(input.target, rawArgs, {
      ...opts,
      stdin: `${input.rawGitAttributesPaths.map((p) => `:(top,literal)${p}`).join('\0')}\0`
    })
  }
}
