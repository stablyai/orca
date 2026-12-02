import type {
  StackCommitEditability,
  StackCommitEditTarget
} from '../../../../shared/git/history/stack-commit-edit-types'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { blobConversion } from '../diffs/git-blob-read'
import { detectConflictOperation } from './git-conflict-operation'

export type Exec = (
  args: string[],
  extra?: { stdin?: string; env?: NodeJS.ProcessEnv }
) => Promise<string>

const EDITABLE_BLOB_MODES = new Set(['100644', '100755'])

export function execOptions(worktreePath: string, options: GitRuntimeOptions) {
  return { ...gitOptionsForWorktree(worktreePath, options), terminationBarrier: true }
}

export function execIn(worktreePath: string, options: GitRuntimeOptions): Exec {
  const base = execOptions(worktreePath, options)
  return async (args, extra) => (await gitExecFileAsync(args, { ...base, ...extra })).stdout
}

async function isAncestor(exec: Exec, ancestor: string, descendant: string): Promise<boolean> {
  try {
    await exec(['merge-base', '--is-ancestor', ancestor, descendant])
    return true
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 1) {
      return false
    }
    throw error
  }
}

async function tryRevParse(exec: Exec, rev: string): Promise<string | null> {
  try {
    return (await exec(['rev-parse', '-q', '--verify', `${rev}^{commit}`])).trim() || null
  } catch {
    return null
  }
}

export function gitPath(filePath: string): string {
  return filePath.replace(/\\/g, '/')
}

/** `<mode> <type> <oid>` of a path in a commit, or null when the path is absent. */
export async function readTreeEntry(
  exec: Exec,
  commitOid: string,
  filePath: string
): Promise<{ mode: string; type: string; oid: string } | null> {
  const stdout = await exec(['ls-tree', '-z', '--full-tree', commitOid, '--', gitPath(filePath)])
  const record = stdout.split('\0').find(Boolean)
  if (!record) {
    return null
  }
  const [mode = '', type = '', oid = ''] = record.slice(0, record.indexOf('\t')).split(' ')
  return { mode, type, oid }
}

export async function readParents(exec: Exec, commitOid: string): Promise<string[]> {
  const [, ...parents] = (await exec(['rev-list', '--parents', '-n', '1', commitOid]))
    .trim()
    .split(' ')
  return parents.filter(Boolean)
}

export async function checkEditability(
  worktreePath: string,
  exec: Exec,
  target: StackCommitEditTarget,
  options: GitRuntimeOptions
): Promise<StackCommitEditability> {
  if ((await detectConflictOperation(worktreePath, options)) !== 'unknown') {
    return { editable: false, reason: 'operation-in-progress' }
  }
  const { commitOid, baseOid } = target
  if (
    !(await isAncestor(exec, commitOid, 'HEAD')) ||
    (baseOid && (await isAncestor(exec, commitOid, baseOid)))
  ) {
    return { editable: false, reason: 'not-in-stack' }
  }
  const mergesAfter = Number(
    (await exec(['rev-list', '--min-parents=2', '--count', `${commitOid}..HEAD`])).trim()
  )
  if (mergesAfter > 0 || (await readParents(exec, commitOid)).length > 1) {
    return { editable: false, reason: 'merge-in-range' }
  }
  const entry = await readTreeEntry(exec, commitOid, target.filePath)
  // The diff shows textconv output for such paths, which is not the stored blob.
  if (
    !entry ||
    entry.type !== 'blob' ||
    !EDITABLE_BLOB_MODES.has(entry.mode) ||
    (await blobConversion(worktreePath, target.filePath, options).hasDriver)
  ) {
    return { editable: false, reason: 'unsupported-file' }
  }
  return { editable: true, pushed: await isPushed(exec, commitOid) }
}

/** Rewriting the commit diverges from a remote branch that already contains it. */
async function isPushed(exec: Exec, commitOid: string): Promise<boolean> {
  for (const rev of ['@{upstream}', '@{push}']) {
    const remoteOid = await tryRevParse(exec, rev)
    if (remoteOid && (await isAncestor(exec, commitOid, remoteOid))) {
      return true
    }
  }
  return false
}

export async function getStackCommitEditability(
  worktreePath: string,
  target: StackCommitEditTarget,
  options: GitRuntimeOptions = {}
): Promise<StackCommitEditability> {
  return checkEditability(worktreePath, execIn(worktreePath, options), target, options)
}

export function stackCommitEditBlockMessage(
  reason: Exclude<StackCommitEditability, { editable: true }>['reason']
): string {
  switch (reason) {
    case 'not-in-stack':
      return 'This commit is not part of the current branch stack.'
    case 'merge-in-range':
      return 'Commits with merges after them cannot be edited here.'
    case 'operation-in-progress':
      return 'Finish the current merge or rebase before editing a commit.'
    case 'unsupported-file':
      return 'This file cannot be edited in this commit.'
  }
}
