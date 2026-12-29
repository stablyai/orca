import { FOLDER_PROJECT_STATUS_READ_ERROR } from '#shared/git/status/folder-project-status-read-error'
import { isRemoteExecutionHostId } from '../../shared/execution-host/execution-host'
import type { GitStatusEntry } from '../../shared/git/status/git-status-types'
import type { MultiRepoRepositoryStatus } from '../../shared/project/source-control/multi-repo-source-control-types'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

function memberEntries(repo: MultiRepoRepositoryStatus): GitStatusEntry[] {
  if (repo.error) {
    throw new RuntimeClientError('runtime_error', `${repo.displayName}: ${repo.error}`)
  }
  const entries: GitStatusEntry[] = []
  for (const change of repo.changes) {
    const path = `${repo.relativePath}/${change.path}`
    if (change.unmerged) {
      entries.push({ path, area: 'unstaged', status: 'modified', conflictStatus: 'unresolved' })
      continue
    }
    if (change.staged) {
      entries.push({
        path,
        area: 'staged',
        status:
          change.indexStatus === 'D'
            ? 'deleted'
            : change.indexStatus === 'R'
              ? 'renamed'
              : 'modified',
        // The editor routes diffs to the member checkout, so the rename source stays member-relative.
        oldPath: change.oldPath
      })
    }
    if (change.unstaged) {
      entries.push(
        change.untracked
          ? { path, area: 'untracked', status: 'untracked' }
          : {
              path,
              area: 'unstaged',
              status: change.worktreeStatus === 'D' ? 'deleted' : 'modified'
            }
      )
    }
  }
  return entries
}

/** Only for commands the user runs: it may start the checkout's stopped WSL distro. */
export async function readFileChanges(client: RuntimeClient, selector: string) {
  const shown = await client.call('worktree.show', {
    worktree: selector
  })
  const row = shown.result.worktree
  if (!row.taskFolderRoot) {
    const status = await client.call('git.status', {
      worktree: selector,
      includeUpstreamStatus: false,
      wakeWslDistro: true
    })
    // Git words a checkout's missing .git the same way, but only a folder project's row has no HEAD.
    const isFolderProject =
      !row.head && status.result.readError === FOLDER_PROJECT_STATUS_READ_ERROR
    const readError = isFolderProject ? undefined : status.result.readError
    return { status, worktree: selector, readError }
  }
  if (isRemoteExecutionHostId(row.hostId)) {
    throw new RuntimeClientError(
      'runtime_error',
      'Open changed files on the host that owns the task folder.'
    )
  }
  const worktree = row.identity ? `identity:${row.identity.key}` : `id:${row.id}`
  const snapshot = await client.call('git.taskFolderStatus', {
    worktree,
    wakeWslDistro: true
  })
  const { repositories } = snapshot.result
  const roots = new Set(repositories.map((repo) => repo.rootPath))
  const missing = row.taskFolderMembers?.find(
    (member) => member.kind === 'git' && !roots.has(member.checkoutPath)
  )
  if (missing) {
    throw new RuntimeClientError('runtime_error', `Missing checkout for ${missing.displayName}.`)
  }
  return {
    worktree,
    status: { ...snapshot, result: { entries: repositories.flatMap(memberEntries) } }
  }
}
