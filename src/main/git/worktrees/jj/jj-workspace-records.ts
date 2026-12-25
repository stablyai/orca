import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import { isColocatedJjRepo, runJj } from './jj-command'

export type JjWorkspace = { name: string; root: string | null }

const WORKSPACE_LIST_TEMPLATE = 'json({"name" => name, "root" => root}) ++ "\\n"'

export async function listJjWorkspaces(repoPath: string): Promise<JjWorkspace[]> {
  const stdout = await runJj(repoPath, [
    '--ignore-working-copy',
    'workspace',
    'list',
    '-T',
    WORKSPACE_LIST_TEMPLATE
  ])
  return stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as JjWorkspace)
}

export async function forgetWorkspaceAt(
  repoPath: string,
  workspaces: readonly JjWorkspace[],
  path: string
): Promise<string[]> {
  const names = workspaces
    .filter(({ root }) => root !== null && areWorktreePathsEqual(root, path))
    .map(({ name }) => name)
  if (names.length > 0) {
    await runJj(repoPath, ['--ignore-working-copy', 'workspace', 'forget', '--', ...names])
  }
  return names
}

/** Drops jj's record of a deleted checkout. Best effort: the files are already gone. */
export async function forgetRemovedJjWorkspace(
  repoPath: string,
  worktreePath: string,
  options: Pick<GitWorktreeExecOptions, 'wslDistro'>
): Promise<void> {
  if (!(await isColocatedJjRepo(repoPath, options))) {
    return
  }
  try {
    await forgetWorkspaceAt(repoPath, await listJjWorkspaces(repoPath), worktreePath)
  } catch (error) {
    console.warn(`[jj] could not forget the workspace at ${worktreePath}`, error)
  }
}
