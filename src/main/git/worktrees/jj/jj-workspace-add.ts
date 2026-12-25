import { mkdir } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { removeWorktree } from '../removal/worktree-removal'
import {
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  type AddWorktreeOptions
} from '../worktree-operation-options'
import { runJj } from './jj-command'
import { forgetWorkspaceAt, listJjWorkspaces } from './jj-workspace-records'

function uniqueWorkspaceName(path: string, taken: ReadonlySet<string>): string {
  const base = basename(path)
  let name = base
  for (let suffix = 2; taken.has(name); suffix += 1) {
    name = `${base}-${suffix}`
  }
  return name
}

/**
 * Registers the workspace with jj, then lets Git check out the branch so hooks, filters, progress
 * and bases jj has not imported yet behave as they do for `git worktree add`.
 */
export async function addJjWorkspace(args: {
  repoPath: string
  worktreePath: string
  branch: string
  startPoint: string | undefined
  checkoutWorkersArgs: Promise<string[]> | string[]
  options: AddWorktreeOptions
  onStderr?: (stderrChunk: string) => void
}): Promise<void> {
  const { repoPath, worktreePath, branch, options } = args
  const timeout = resolveWorktreeAddTimeoutMs()
  const workspaces = await listJjWorkspaces(repoPath)
  const forgotten = options.pathProvenAbsent
    ? await forgetWorkspaceAt(repoPath, workspaces, worktreePath)
    : []
  const taken = new Set(
    workspaces.map(({ name }) => name).filter((name) => !forgotten.includes(name))
  )
  const checkoutArgs = options.checkoutExistingBranch
    ? ['--no-guess', branch]
    : [
        '--no-track',
        '-b',
        branch,
        args.startPoint ??
          (
            await gitExecFileAsync(
              ['rev-parse', '--verify', 'HEAD'],
              gitExecOptions(repoPath, options)
            )
          ).stdout.trim()
      ]

  // Unlike Git, jj does not create missing parent folders.
  await mkdir(dirname(worktreePath), { recursive: true })
  let registered = false
  try {
    await runJj(
      repoPath,
      [
        'workspace',
        'add',
        '--colocate',
        '-r',
        'root()',
        '--name',
        uniqueWorkspaceName(worktreePath, taken),
        '--',
        worktreePath
      ],
      { timeout, ...(options.signal ? { signal: options.signal } : {}) }
    )
    registered = true
    await gitExecFileAsync(
      [...(await args.checkoutWorkersArgs), 'checkout', '--progress', ...checkoutArgs, '--'],
      {
        ...gitExecOptions(worktreePath, options),
        admissionClass: 'checkout',
        timeout,
        ...(args.onStderr ? { onStderr: args.onStderr } : {})
      }
    )
  } catch (error) {
    if (registered || options.pathProvenAbsent) {
      await removeWorktree(repoPath, worktreePath, true, {
        deleteBranch: !options.checkoutExistingBranch,
        forceBranchDelete: !options.checkoutExistingBranch
      }).catch((cleanupError: unknown) =>
        console.warn(`[jj] failed to roll back ${worktreePath} after failed add`, cleanupError)
      )
    }
    throw error
  }
  // Until jj sees the checkout, `jj log` elsewhere shows this workspace on the root commit.
  await runJj(worktreePath, ['util', 'snapshot'], { timeout }).catch((error: unknown) =>
    console.warn(`[jj] first snapshot failed for ${worktreePath}`, error)
  )
}
