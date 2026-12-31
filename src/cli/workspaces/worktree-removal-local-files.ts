import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { requirePathExistenceResults } from '#shared/file-access/path-existence-batch'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import type { RuntimeWorktreeRemoveResult } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { isFolderWorkspaceInstanceId } from '#shared/worktree/id'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'

const LISTED_PATHS = 10

type RemovalTarget = {
  id: string
  path: string
  isMainWorktree?: boolean
  taskFolderMembers?: TaskFolderMemberCheckout[]
}

/**
 * The host's own removal checks trust `git status`, which shows neither hidden tracked edits nor
 * ignored files. Refuses over the first and returns a warning about the second.
 */
export async function checkLocalFilesBeforeRemoval(
  client: RuntimeClient,
  selector: string,
  worktree: RemovalTarget
): Promise<string | undefined> {
  // Removal refuses a main checkout itself.
  if (worktree.isMainWorktree) {
    return undefined
  }
  const warnings = [
    // A folder entry has no checkout of its own, only its members'.
    isFolderWorkspaceInstanceId(worktree.id) ? undefined : await checkCheckout(client, selector),
    uncheckedMembersWarning(worktree)
  ].filter((warning) => warning !== undefined)
  return warnings.length > 0 ? warnings.join(' ') : undefined
}

/** Carries the warning in --json output, where nothing else is printed. */
export function withLocalFilesWarning(
  response: RuntimeRpcSuccess<RuntimeWorktreeRemoveResult>,
  localFilesWarning: string | undefined
): RuntimeRpcSuccess<RuntimeWorktreeRemoveResult> {
  if (!localFilesWarning) {
    return response
  }
  const { warning } = response.result
  return {
    ...response,
    result: {
      ...response.result,
      warning: warning ? `${warning} ${localFilesWarning}` : localFilesWarning
    }
  }
}

async function checkCheckout(client: RuntimeClient, selector: string): Promise<string | undefined> {
  let files: WorktreeAtRiskLocalFiles
  try {
    files = (await client.call('git.atRiskLocalFiles', { worktree: selector })).result
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_259)) {
      return undefined
    }
    // Without any answer from the host, stop before deleting.
    if (!(error instanceof RuntimeRpcFailureError)) {
      throw error
    }
    return uncheckedWarning(error.message)
  }
  if (files.trackedEdits) {
    // A missing or broken checkout also fails the scan; the host's removal knows how to handle those.
    if (!files.complete && (await isBrokenCheckout(client, selector, files.count > 0))) {
      return uncheckedWarning('Git cannot read its checkout.')
    }
    throw await hiddenEditsError(client, selector, files)
  }
  if (files.count > 0) {
    return `Removing this workspace also deletes files that git status does not list and the main checkout has no identical copy of: ${formatPaths(files.paths ?? files.samplePaths, files.count, files.complete)}.`
  }
  return files.complete
    ? undefined
    : 'Orca could not check every file that git status does not list; removing this workspace may delete some that exist only here.'
}

function uncheckedWarning(reason: string): string {
  return `Orca could not check this workspace for files that exist only here: ${reason}`
}

async function isBrokenCheckout(
  client: RuntimeClient,
  selector: string,
  foundFiles: boolean
): Promise<boolean> {
  // Inside another repository, Git answers for that one when this checkout has lost its .git.
  if (await isGitFileAbsent(client, selector)) {
    return true
  }
  if (foundFiles) {
    return false
  }
  const status = await client.call('git.status', { worktree: selector })
  return status.result.readError !== undefined
}

async function isGitFileAbsent(client: RuntimeClient, selector: string): Promise<boolean> {
  try {
    const { result } = await client.call<unknown>('files.pathsExist', {
      worktree: selector,
      relativePaths: ['.git']
    })
    const [gitFile] = requirePathExistenceResults(result, 1)
    return 'exists' in gitFile && !gitFile.exists
  } catch (error) {
    // A host that cannot tell has not shown that the file is gone.
    if (error instanceof RuntimeRpcFailureError) {
      return false
    }
    throw error
  }
}

async function hiddenEditsError(
  client: RuntimeClient,
  selector: string,
  files: WorktreeAtRiskLocalFiles
): Promise<RuntimeClientError> {
  const listed = files.paths ?? files.samplePaths
  const edits = await findTrackedPaths(client, selector, listed)
  const what =
    'edits to tracked files that git status does not show (skip-worktree, assume-unchanged, or set aside by a paused rebase or merge)'
  const found = edits.length > 0 || files.complete ? 'has' : 'may have'
  const names =
    edits.length > 0
      ? `: ${formatPaths(edits, edits.length, files.complete)}.`
      : listed.length > 0
        ? `. Files that exist only here: ${formatPaths(listed, files.count, files.complete)}.`
        : '.'
  return new RuntimeClientError(
    'worktree_hidden_edits',
    `Nothing was removed: this workspace ${found} ${what}${names}`,
    {
      atRiskLocalFiles: files,
      nextSteps: [
        ...(found === 'may have'
          ? [
              'Retry if the computer was busy: the check stops after a few seconds.',
              'Run `git ls-files -v` in the workspace: a lowercase letter or S marks a file whose edits git status hides.'
            ]
          : []),
        'Save the edits elsewhere, or pass --force to remove the workspace and lose them.'
      ]
    }
  )
}

/** The scan lists ignored files and tracked edits together. Empty when they can't be told apart. */
async function findTrackedPaths(
  client: RuntimeClient,
  selector: string,
  listed: string[]
): Promise<string[]> {
  // Only ignored folders are listed as a folder.
  const paths = listed.filter((path) => !path.endsWith('/'))
  if (paths.length === 0) {
    return []
  }
  try {
    const { result } = await client.call('git.checkIgnored', { worktree: selector, paths })
    const ignored = new Set(result)
    return paths.filter((path) => !ignored.has(path))
  } catch {
    // The refusal stands without exact names.
    return []
  }
}

/** The scan covers one checkout, but removal also deletes a multi-repo workspace's other ones. */
function uncheckedMembersWarning(worktree: RemovalTarget): string | undefined {
  const members = (worktree.taskFolderMembers ?? []).filter(
    ({ kind, checkoutPath }) =>
      kind === 'git' &&
      !(
        isPathInsideOrEqual(worktree.path, checkoutPath) &&
        isPathInsideOrEqual(checkoutPath, worktree.path)
      )
  )
  if (members.length === 0) {
    return undefined
  }
  const names = members.map(({ displayName }) => displayName)
  return `Orca did not check these repositories of the workspace for ignored files and edits that git status hides: ${formatPaths(names, names.length, true)}.`
}

function formatPaths(paths: readonly string[], count: number, complete: boolean): string {
  const shown = paths.slice(0, LISTED_PATHS)
  const names = shown.map((path) => escapeTerminalControlCharacters(path, true)).join(', ')
  if (count > shown.length) {
    return `${names} +${count - shown.length}${complete ? '' : ' or'} more`
  }
  return complete ? names : `${names} and possibly more`
}
