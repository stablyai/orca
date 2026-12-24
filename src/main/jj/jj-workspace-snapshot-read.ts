import {
  JJ_SNAPSHOT_CHANGE_TEMPLATE,
  JJ_SNAPSHOT_COMMIT_TEMPLATE,
  JJ_SNAPSHOT_COMMITS_REVSET,
  capJjSnapshotRows,
  parseJjSnapshotChanges,
  parseJjSnapshotCommits,
  type JjWorkspaceSnapshot
} from '../../shared/jj/jj-workspace-snapshot'
import {
  isJjOperationId,
  jjExecFileAsync,
  jjReadAtOperationAsync,
  readJjOperationId,
  type JjExecFile
} from './jj-exec-file'

export type ReadJjWorkspaceSnapshotOptions = {
  signal?: AbortSignal
  exec?: JjExecFile
}

/**
 * Reads a jj workspace as of its current operation, without snapshotting the working copy. Rejects
 * when the repo has independent operation heads or jj's output is not understood. The caller must
 * already have verified `workspaceRoot` is the exact root of a jj workspace: jj itself would
 * otherwise search parent directories for one.
 */
export async function readJjWorkspaceSnapshot(
  workspaceRoot: string,
  options: ReadJjWorkspaceSnapshotOptions = {}
): Promise<JjWorkspaceSnapshot> {
  const exec = options.exec ?? jjExecFileAsync
  const operationId = await readJjOperationId(exec, { cwd: workspaceRoot, signal: options.signal })
  return readJjWorkspaceSnapshotAtOperation(workspaceRoot, operationId, options)
}

/** The same read for an operation the caller already holds, so later reads match an earlier one. */
export async function readJjWorkspaceSnapshotAtOperation(
  workspaceRoot: string,
  operationId: string,
  options: ReadJjWorkspaceSnapshotOptions = {}
): Promise<JjWorkspaceSnapshot> {
  if (!isJjOperationId(operationId)) {
    throw new Error('invalid jj operation id')
  }
  const exec = options.exec ?? jjExecFileAsync
  const execOptions = { cwd: workspaceRoot, signal: options.signal }
  const commitsOutput = await jjReadAtOperationAsync(
    exec,
    operationId,
    ['log', '--no-graph', '-r', JJ_SNAPSHOT_COMMITS_REVSET, '-T', JJ_SNAPSHOT_COMMIT_TEMPLATE],
    execOptions
  )
  const commits = parseJjSnapshotCommits(commitsOutput.stdout)
  const workingCopies = commits?.filter((commit) => commit.isWorkingCopy) ?? []
  if (!commits || workingCopies.length !== 1) {
    throw new Error('unrecognized `jj log` output')
  }
  const [{ isWorkingCopy: _current, conflictedPaths, ...workingCopy }] = workingCopies
  // The working copy names its parents; a row that merely appeared in the listing is not one.
  const parents = workingCopy.parentCommitIds.map((parentId) => {
    const row = commits.find((commit) => !commit.isWorkingCopy && commit.commitId === parentId)
    if (!row) {
      throw new Error('jj did not list a parent of the working copy')
    }
    const { isWorkingCopy: _isWorkingCopy, conflictedPaths: _paths, ...parent } = row
    return parent
  })
  const changesOutput = await jjReadAtOperationAsync(
    exec,
    operationId,
    ['diff', '-r', '@', '-T', JJ_SNAPSHOT_CHANGE_TEMPLATE],
    execOptions
  )
  const changes = parseJjSnapshotChanges(changesOutput.stdout)
  if (!changes) {
    throw new Error('unrecognized `jj diff` output')
  }
  const cappedChanges = capJjSnapshotRows(
    changes,
    (change) => change.path.length + (change.sourcePath?.length ?? 0)
  )
  const cappedConflicts = capJjSnapshotRows(conflictedPaths, (path) => path.length)
  return {
    operationId,
    workingCopy,
    parents,
    changes: cappedChanges.rows,
    changesTruncated: cappedChanges.truncated,
    conflictedPaths: cappedConflicts.rows,
    conflictedPathsTruncated: cappedConflicts.truncated
  }
}
