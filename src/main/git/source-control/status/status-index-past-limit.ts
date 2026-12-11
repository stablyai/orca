import { gitExecutableBitChange } from '../../../../shared/git/status/git-executable-bit-change'
import { isGitUsageExitError } from '../../../../shared/git/commands/git-command-failure-text'
import { GIT_RAW_CHANGE_HEADER } from '../../../../shared/git/diff/git-change-list'
import {
  parseUnmergedStageRecord,
  unmergedEntryFromStages,
  unmergedXyFromStages
} from '../../../../shared/git/status/git-status-conflict-entries'
import {
  parseStatusChar,
  parseSubmoduleStatus
} from '../../../../shared/git/status/git-status-porcelain-parser'
import type {
  GitExecutableBitChange,
  GitStatusEntry
} from '../../../../shared/git/status/git-status-types'
import { gitOptionalLocksDisabledEnv } from '../../command-runner/git-environment/git-process-env'
import { gitReadOptionsForWorktree } from '../../command-runner/git-runtime-options'
import { withLocalGitCapabilityCacheForExecution } from '../../command-runner/host-routing/git-capability-state'
import { gitStreamStdout, type GitStreamOptions } from '../../command-runner/git-stream-stdout'
import type { GetStatusOptions } from './get-status-options'

// --raw keeps gitlink modes; --relative and --ignore-submodules=dirty match status rows;
// --diff-filter=u leaves conflicts to ls-files so a huge merge cannot flood this read.
// --no-renames: rename detection runs over the whole index before output, so it would repeat
// status's pass; listed renames are skipped by path and oldPath, unlisted ones show as add + delete.
const CACHED_DIFF_ARGS = [
  'diff',
  '--cached',
  '--raw',
  '--no-abbrev',
  '-z',
  '--relative',
  '--ignore-submodules=dirty',
  '--diff-filter=u',
  '--no-renames'
]
const UNMERGED_STAGE_ARGS = ['ls-files', '-u', '-z']
const GITLINK_MODE = '160000'

type IndexReadOptions = Omit<GitStreamOptions, 'onStdout'>

/** Porcelain prints unmerged rows after all changed rows, so a capped read can hide staged and
 * conflicted paths; read up to `limit` of each from the index. */
export async function readIndexRowsPastLimit(
  worktreePath: string,
  hostWorktreePath: string,
  listed: readonly GitStatusEntry[],
  options: GetStatusOptions,
  limit: number
): Promise<GitStatusEntry[]> {
  const gitOptions: IndexReadOptions = {
    ...gitReadOptionsForWorktree(worktreePath, options),
    // Read-only polls must not compete with terminal Git for index.lock.
    env: gitOptionalLocksDisabledEnv()
  }
  // Best-effort supplement: on failure, the capped rows stand alone.
  const withoutRowsOnFailure = (error: unknown): GitStatusEntry[] => {
    if (options.signal?.aborted) {
      throw error
    }
    return []
  }
  const [staged, unmerged] = await Promise.all([
    readStagedRows(listed, limit, gitOptions).catch(withoutRowsOnFailure),
    readUnmergedRows(hostWorktreePath, listed, limit, gitOptions).catch(withoutRowsOnFailure)
  ])
  return [...staged, ...unmerged]
}

async function readStagedRows(
  listed: readonly GitStatusEntry[],
  limit: number,
  gitOptions: IndexReadOptions
): Promise<GitStatusEntry[]> {
  const reader = new CachedDiffReader(listed, limit)
  await gitStreamStdout(CACHED_DIFF_ARGS, {
    ...gitOptions,
    onStdout: (chunk) => reader.update(chunk)
  })
  return reader.staged
}

// The index stages give the conflict kind porcelain's `u` row has; raw diff marks a conflict only `U`.
async function readUnmergedRows(
  hostWorktreePath: string,
  listed: readonly GitStatusEntry[],
  limit: number,
  gitOptions: IndexReadOptions
): Promise<GitStatusEntry[]> {
  const readStages = async (args: string[]): Promise<UnmergedStageReader> => {
    const reader = new UnmergedStageReader(listed, limit)
    await gitStreamStdout(args, { ...gitOptions, onStdout: (chunk) => reader.update(chunk) })
    return reader
  }
  // --sparse (Git 2.35+) keeps a sparse index unexpanded; conflicts are never inside a sparse
  // directory. Older Git rejects it, so the cached capability skips the flag on later polls.
  const reader = await withLocalGitCapabilityCacheForExecution(gitOptions, (capabilities) =>
    capabilities.runWithFallback(
      'ls-files-sparse',
      () => readStages([...UNMERGED_STAGE_ARGS, '--sparse']),
      () => readStages(UNMERGED_STAGE_ARGS),
      isGitUsageExitError
    )
  )
  const entries = await Promise.all(
    Array.from(reader.stagesByPath, ([path, { stages, modes }]) =>
      unmergedEntryFromStages(hostWorktreePath, path, unmergedXyFromStages(stages), modes)
    )
  )
  return entries.filter((entry) => entry !== null)
}

/** Groups the stages of each unlisted conflict and stops Git at the first path past `limit`. */
class UnmergedStageReader {
  private carry = ''
  private readonly listedConflicts: Set<string>
  readonly stagesByPath = new Map<string, { stages: number[]; modes: string[] }>()

  constructor(
    listed: readonly GitStatusEntry[],
    private readonly limit: number
  ) {
    this.listedConflicts = new Set(
      listed.filter((entry) => entry.conflictKind !== undefined).map((entry) => entry.path)
    )
  }

  update(chunk: string): boolean {
    const records = (this.carry + chunk).split('\0')
    this.carry = records.pop() ?? ''
    return records.some((record) => this.readRecord(record))
  }

  private readRecord(record: string): boolean {
    const row = parseUnmergedStageRecord(record)
    if (!row || this.listedConflicts.has(row.path)) {
      return false
    }
    const collected = this.stagesByPath.get(row.path)
    if (collected) {
      collected.stages.push(row.stage)
      collected.modes.push(row.mode)
      return false
    }
    // ls-files lists a path's stages together, so every collected path is complete here.
    if (this.stagesByPath.size >= this.limit) {
      return true
    }
    this.stagesByPath.set(row.path, { stages: [row.stage], modes: [row.mode] })
    return false
  }
}

class CachedDiffReader {
  private carry = ''
  private header:
    | ({ code: string; indexOid: string; gitlink: boolean } & GitExecutableBitChange)
    | null = null
  private readonly listedStaged: Set<string>
  readonly staged: GitStatusEntry[] = []

  constructor(
    listed: readonly GitStatusEntry[],
    private readonly limit: number
  ) {
    this.listedStaged = new Set(
      listed
        .filter((entry) => entry.area === 'staged')
        .flatMap((entry) =>
          entry.oldPath === undefined ? [entry.path] : [entry.path, entry.oldPath]
        )
    )
  }

  /** Returns true once `limit` unlisted staged rows are collected, so the caller stops Git. */
  update(chunk: string): boolean {
    const fields = (this.carry + chunk).split('\0')
    this.carry = fields.pop() ?? ''
    return fields.some((field) => this.readField(field))
  }

  private readField(field: string): boolean {
    if (this.header === null) {
      const match = GIT_RAW_CHANGE_HEADER.exec(field)
      if (!match?.groups) {
        throw new Error('Invalid Git change record')
      }
      this.header = {
        code: match.groups.code,
        indexOid: match.groups.newOid,
        ...gitExecutableBitChange(match.groups.oldMode, match.groups.newMode),
        gitlink: match.groups.oldMode === GITLINK_MODE || match.groups.newMode === GITLINK_MODE
      }
      return false
    }
    const { code, gitlink, ...stagedFields } = this.header
    this.header = null
    if (this.listedStaged.has(field)) {
      return false
    }
    this.staged.push({
      path: field,
      status: parseStatusChar(code),
      area: 'staged',
      ...stagedFields,
      // Porcelain v2 gives a staged gitlink with a clean checkout `S...`.
      ...(gitlink ? { submodule: parseSubmoduleStatus('S...', code) } : {})
    })
    return this.staged.length >= this.limit
  }
}
