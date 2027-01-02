import {
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitResult,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import type { KnownDirtyFiles } from './git-checkpoint-lfs-stage'
import { isGitAttributesPath } from './git-checkpoint-lfs-filters'
import type { CleanHeadCapture } from './git-checkpoint-seed'
import { readCaptureConfig, type CaptureRepositoryInfo } from './git-checkpoint-repo-probe'

/** What the check for an unchanged workspace learned, so the capture right after it need not ask Git again. */
export type CaptureLook = {
  /** Skips looking for a clean tree; a stale `true` only costs the general capture. */
  differsFromHead?: boolean
  config?: CheckpointGitResult
  repository?: CaptureRepositoryInfo
  clean?: Promise<CleanHeadCapture | null>
  dirty?: LookedDirtyFiles | undefined
}

/** Changes against the kept index of `tree`. */
export type LookedDirtyFiles = KnownDirtyFiles & {
  tree: string
  /** What `git diff-tree` from `tree` to HEAD prints; absent when the look did not cover the whole repository. */
  headDiff: string | undefined
  /** The files missing in HEAD that staging would leave out now, if already asked. */
  noLongerStaged?: Promise<Set<string> | undefined>
}

export type CheckpointProbe = {
  repository: Promise<CheckpointGitResult>
  config: Promise<CheckpointGitResult>
}

/** Ask about the repository, a checkpoint in it and its config at once; null in WSL, which keeps no index. */
export function probeCheckpoint(
  target: CheckpointGitTarget,
  checkpointRef: string
): CheckpointProbe | null {
  if (checkpointWslDistro(target.cwd, target.wslDistro)) {
    return null
  }
  const repository = runCheckpointGit(
    target,
    [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
      '--show-toplevel',
      '--show-prefix',
      '--git-path',
      'index',
      `${checkpointRef}^{commit}`,
      `${checkpointRef}^{tree}`,
      `${checkpointRef}^1`,
      'HEAD^{commit}',
      'HEAD^{tree}'
    ],
    { allowNonZeroExit: true }
  )
  const config = readCaptureConfig(target)
  // The caller may give up before it awaits these.
  repository.catch(() => {})
  config.catch(() => {})
  return { repository, config }
}

/** The changes in `git status --porcelain=v2 -z` output; undefined when one is not plain or can change LFS rules. */
export function readLook(
  stdout: string,
  wholeRepository: boolean
): Pick<LookedDirtyFiles, 'entries' | 'headDiff'> | undefined {
  const entries: KnownDirtyFiles['entries'] = []
  let headDiff = ''
  for (const record of stdout.split('\0')) {
    if (record === '' || record.startsWith('# ')) {
      continue
    }
    if (record.startsWith('? ')) {
      entries.push({ relFromTop: record.slice(2), deletedInWorktree: false, untracked: true })
      continue
    }
    const fields = record.split(' ')
    if (fields[0] !== '1' || fields.length < 9) {
      return undefined
    }
    const [, state = '', , headMode, indexMode, , headOid, indexOid] = fields
    const relFromTop = fields.slice(8).join(' ')
    if (state[0] !== '.') {
      headDiff += `:${indexMode} ${headMode} ${indexOid} ${headOid} ${state[0]}\0${relFromTop}\0`
    }
    if (state[1] !== '.') {
      entries.push({ relFromTop, deletedInWorktree: state[1] === 'D', untracked: false })
    }
  }
  return entries.some((entry) => isGitAttributesPath(entry.relFromTop))
    ? undefined
    : { entries, headDiff: wholeRepository ? headDiff : undefined }
}

/** Whether a file outside `lfsPaths` is surely not as in HEAD; only the clean-tree check updates submodules. */
export function lookDiffersFromHead(stdout: string, lfsPaths: ReadonlySet<string>): boolean {
  const records = stdout.split('\0')
  return (
    !records.some((record) => /^1 .. S/.test(record)) &&
    records.some((record) =>
      record.startsWith('? ')
        ? !lfsPaths.has(record.slice(2))
        : /^1 \.[MDT] N/.test(record) && !lfsPaths.has(record.split(' ').slice(8).join(' '))
    )
  )
}
