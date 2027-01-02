import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { gitStreamStdout } from '../../../git/command-runner/git-stream-stdout'
import {
  CHECKPOINT_INDEX_CONFIG,
  NO_UNTRACKED_CACHE,
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import {
  disableLfsFilterConfigArgs,
  isGitAttributesPath,
  listLfsFilteredPaths
} from './git-checkpoint-lfs-filters'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'
import { listUnopenedFolders } from './git-checkpoint-unread-files'

type DirtyStatusEntry = {
  relFromTop: string
  deletedInWorktree: boolean
  untracked: boolean
}

/** The changed and new files an earlier `git status` found with the index that is staged into. */
export type KnownDirtyFiles = {
  entries: DirtyStatusEntry[]
  unopenedFolders: string[]
  /** Which of them the index's own attributes give to an LFS filter, if already asked. */
  lfsPaths?: Promise<Set<string>>
}

/** Git options that read files byte for byte and keep Git LFS out of the repository's own store. */
function scratchIndexGitArgs(input: {
  longPaths: readonly string[]
  privateLfs: string
  lfsFilters: readonly string[]
}): string[] {
  return [
    ...CHECKPOINT_INDEX_CONFIG,
    ...input.longPaths,
    '-c',
    'core.autocrlf=false',
    '-c',
    'core.safecrlf=false',
    '-c',
    `lfs.storage=${input.privateLfs}`,
    ...disableLfsFilterConfigArgs(input.lfsFilters)
  ]
}

async function streamDirtyStatusEntries(input: {
  target: CheckpointGitTarget
  longPaths: readonly string[]
  privateLfs: string
  lfsFilters: readonly string[]
  env: NodeJS.ProcessEnv
  includeUntracked: boolean
  /** Save the stats of files found unchanged in the scratch index, so staging does not hash them again. */
  refreshIndex?: boolean
}): Promise<{ entries: DirtyStatusEntry[]; unopenedFolders: string[] }> {
  const wslDistro = checkpointWslDistro(input.target.cwd, input.target.wslDistro)
  const entries: DirtyStatusEntry[] = []
  let buffer = ''
  const consume = (record: string) => {
    if (record.length < 4) {
      return
    }
    const xy = record.slice(0, 2)
    if (xy === '??' || xy[1] !== ' ') {
      const relFromTop = record.slice(3)
      if (relFromTop) {
        entries.push({
          relFromTop,
          deletedInWorktree: xy[1] === 'D',
          untracked: xy === '??'
        })
      }
    }
  }
  const gitArgs = scratchIndexGitArgs(input)
  const { stderr } = await gitStreamStdout(
    [
      ...gitArgs,
      ...NO_UNTRACKED_CACHE,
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
      admissionTier: input.target.admissionTier ?? 'interactive',
      terminationBarrier: input.target.terminationBarrier,
      ...(input.refreshIndex ? { optionalLocksDisabled: false } : {}),
      onStdout: (chunk) => {
        buffer += chunk
        let nul = buffer.indexOf('\0')
        while (nul !== -1) {
          consume(buffer.slice(0, nul))
          buffer = buffer.slice(nul + 1)
          nul = buffer.indexOf('\0')
        }
        return undefined
      }
    }
  )
  if (buffer.length > 0) {
    consume(buffer)
  }
  const unopenedFolders = await listUnopenedFolders({
    target: input.target,
    env: input.env,
    gitArgs,
    stderr
  })
  return { entries, unopenedFolders }
}

const readPathKind = (file: string) =>
  lstat(file)
    .then((info) => (info.isDirectory() ? 'folder' : 'file'))
    .catch(() => 'gone')

function isVanishedFileError(error: unknown): boolean {
  const stderr =
    typeof error === 'object' && error !== null && 'stderr' in error ? String(error.stderr) : ''
  const message = error instanceof Error ? `${error.message} ${stderr}` : String(error)
  return /pathspec .+ did not match any files|(?:unable to stat '.+'|(?:open|readlink)\(".+"\)): No such file or directory/i.test(
    message
  )
}

type StageInput = {
  target: CheckpointGitTarget
  topLevel: string
  longPaths: readonly string[]
  privateLfs: string
  sparseCheckout: boolean
  updateOnly: boolean
  exclusions: readonly string[]
  lfsFilters: readonly string[]
  env: NodeJS.ProcessEnv
  terminationBarrier?: boolean
  known?: KnownDirtyFiles
  /** Gets the files about to be hashed, relative to `topLevel`; throwing stages nothing. */
  beforeHashing?: (paths: readonly string[]) => Promise<void>
}

function gitRunOptions(input: StageInput) {
  return {
    env: input.env,
    ...(input.terminationBarrier ? { terminationBarrier: true } : {})
  }
}

/** With no LFS filter to avoid, one `git add` stages everything. */
async function stageWithoutLfsFilters(input: StageInput): Promise<string[]> {
  const baseArgs = [
    ...scratchIndexGitArgs(input),
    'add',
    ...(input.sparseCheckout ? ['--sparse'] : []),
    input.updateOnly ? '-u' : '-A'
  ]
  const args =
    input.exclusions.length === 0
      ? [...baseArgs, '--', '.']
      : [...baseArgs, '--pathspec-from-file=-', '--pathspec-file-nul']
  if (input.beforeHashing) {
    const { entries: dirty } = await streamDirtyStatusEntries({
      ...input,
      includeUntracked: !input.updateOnly,
      refreshIndex: true
    })
    await input.beforeHashing(dirty.map((entry) => entry.relFromTop))
  }
  const add = () =>
    runCheckpointGit(input.target, args, {
      ...gitRunOptions(input),
      ...(input.exclusions.length > 0
        ? { stdin: `${['.', ...input.exclusions].join('\0')}\0` }
        : {})
    })
  const { stderr } = await add().catch((error: unknown) => {
    if (!isVanishedFileError(error)) {
      throw error
    }
    return add()
  })
  return listUnopenedFolders({
    target: input.target,
    env: input.env,
    gitArgs: [...CHECKPOINT_INDEX_CONFIG, ...input.longPaths],
    stderr,
    added: true
  })
}

async function removeFromIndex(
  input: StageInput,
  topTarget: CheckpointGitTarget,
  paths: readonly string[]
): Promise<void> {
  if (paths.length > 0) {
    await runCheckpointGit(
      topTarget,
      [...CHECKPOINT_INDEX_CONFIG, 'update-index', '--force-remove', '-z', '--stdin'],
      { ...gitRunOptions(input), stdin: `${paths.join('\0')}\0` }
    )
  }
}

/**
 * Stage workspace files without running LFS clean filters or writing `.git/lfs/objects`.
 * Applies `.gitattributes` updates/deletions to the scratch index first so classification matches
 * `--cached` restore, removes dir-replaced file entries via `update-index --force-remove` without
 * recursing into LFS children, and retries once if a file disappears mid-capture.
 * Returns the folders Git could not open.
 */
export async function stageCheckpointFilesLfsSafe(input: StageInput): Promise<string[]> {
  if (input.lfsFilters.length === 0) {
    return stageWithoutLfsFilters(input)
  }
  const opts = gitRunOptions(input)
  const wslDistro = checkpointWslDistro(input.target.cwd, input.target.wslDistro)
  const topTarget: CheckpointGitTarget = {
    ...input.target,
    cwd: input.topLevel,
    ...(wslDistro ? { wslDistro } : {})
  }
  const gitArgs = scratchIndexGitArgs(input)
  const addListed = async (
    target: CheckpointGitTarget,
    listed: readonly DirtyStatusEntry[],
    exclusions: readonly string[] = []
  ): Promise<void> => {
    // By name, -A exits with 1 for a tracked file whose folder .gitignore covers; -u never reads .gitignore.
    for (const [flag, untracked] of [
      ['-u', false],
      ['-A', true]
    ] as const) {
      const pathspecs = listed
        .filter((entry) => entry.untracked === untracked)
        .map((entry) => `:(top,literal)${entry.relFromTop}`)
      if (pathspecs.length > 0) {
        await runCheckpointGit(
          target,
          [
            ...gitArgs,
            'add',
            ...(input.sparseCheckout ? ['--sparse'] : []),
            flag,
            '--pathspec-from-file=-',
            '--pathspec-file-nul'
          ],
          { ...opts, stdin: `${[...pathspecs, ...exclusions].join('\0')}\0` }
        )
      }
    }
  }
  let next = input.known
  for (let attempt = 0; attempt < 2; attempt++) {
    const known = next
    next = undefined
    const { entries: dirty, unopenedFolders } =
      known ??
      (await streamDirtyStatusEntries({
        target: input.target,
        longPaths: input.longPaths,
        privateLfs: input.privateLfs,
        lfsFilters: input.lfsFilters,
        env: input.env,
        includeUntracked: !input.updateOnly
      }))
    if (dirty.length === 0) {
      return unopenedFolders
    }
    const deletedAttrs: string[] = []
    const liveAttrs: DirtyStatusEntry[] = []
    const payloadEntries: DirtyStatusEntry[] = []
    for (const entry of dirty) {
      if (isGitAttributesPath(entry.relFromTop)) {
        if (entry.deletedInWorktree) {
          deletedAttrs.push(entry.relFromTop)
        } else {
          liveAttrs.push(entry)
        }
      } else {
        payloadEntries.push(entry)
      }
    }
    await removeFromIndex(input, topTarget, deletedAttrs)
    if (liveAttrs.length > 0) {
      try {
        await addListed(topTarget, liveAttrs)
      } catch (error) {
        if (attempt === 0 && isVanishedFileError(error)) {
          continue
        }
        throw error
      }
    }
    if (payloadEntries.length === 0) {
      return unopenedFolders
    }
    const lfsPaths = await (known?.lfsPaths ??
      listLfsFilteredPaths(
        topTarget,
        payloadEntries.map((e) => e.relFromTop),
        input.lfsFilters,
        { cached: true, env: input.env }
      ))
    const indexRemovals: string[] = []
    const toStage: DirtyStatusEntry[] = []
    let moved = false
    for (const entry of payloadEntries) {
      const resolved = resolveContainedHostTarget(input.topLevel, entry.relFromTop, wslDistro)
      const kind = resolved ? await readPathKind(resolved.hostPath) : 'gone'
      moved ||= kind === 'gone' && !entry.deletedInWorktree
      if (kind === 'folder') {
        if (entry.deletedInWorktree) {
          indexRemovals.push(entry.relFromTop)
        } else if (
          !entry.untracked &&
          resolved &&
          (await lstat(path.join(resolved.hostPath, '.git')).then(
            () => true,
            () => false
          ))
        ) {
          // Preserve tracked submodule gitlink commit updates without recursing into ordinary directories.
          toStage.push(entry)
        } else {
          moved ||= !entry.relFromTop.endsWith('/')
        }
        continue
      }
      if (!lfsPaths.has(entry.relFromTop)) {
        toStage.push(entry)
      }
    }
    // A listed file is gone or a folder now: only a new look finds where its content went.
    if (known && moved) {
      continue
    }
    await removeFromIndex(input, topTarget, indexRemovals)
    if (toStage.length === 0) {
      return unopenedFolders
    }
    await input.beforeHashing?.(toStage.map((entry) => entry.relFromTop))
    try {
      await addListed(input.target, toStage, input.exclusions)
      return unopenedFolders
    } catch (error) {
      if (attempt === 0 && isVanishedFileError(error)) {
        continue
      }
      throw error
    }
  }
  throw new Error('Could not stage the workspace for a checkpoint.')
}
