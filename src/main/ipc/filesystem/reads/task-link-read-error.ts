import { readlink, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { PATH_ACCESS_DENIED_MESSAGE } from '../../../filesystem/access/filesystem-auth'
import {
  isDescendantOrEqualExact,
  isENOENT
} from '../../../filesystem/local-file-io/filesystem-path-containment'
import { translateMain } from '../../../i18n/main-i18n'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { readTaskFolderLinkEntries } from '../../../runtime/files/task-folder-link-entries'

export async function explainTaskLinkReadError(
  error: unknown,
  filePath: string,
  store: Pick<RuntimeStore, 'getAllWorktreeMeta' | 'getRepoForHost'>
): Promise<unknown> {
  // A dangling link can fail canonicalization before the editor ever opens the file.
  if (
    !isENOENT(error) &&
    !(error instanceof Error && error.message === PATH_ACCESS_DENIED_MESSAGE)
  ) {
    return error
  }
  try {
    const path = resolve(filePath)
    const owner = Object.entries(store.getAllWorktreeMeta()).find(
      ([, meta]) =>
        (!meta.hostId || meta.hostId === LOCAL_EXECUTION_HOST_ID) &&
        meta.taskFolderRoot &&
        isAbsolute(meta.taskFolderRoot) &&
        isDescendantOrEqualExact(path, meta.taskFolderRoot)
    )
    if (!owner) {
      return error
    }
    const [id, meta] = owner
    const task = meta.taskFolderRoot
    const repo = store.getRepoForHost(getRepoIdFromWorktreeId(id), LOCAL_EXECUTION_HOST_ID)
    if (
      !task ||
      !meta.taskFolderId ||
      repo?.kind !== 'folder' ||
      meta.taskFolderMembers?.some((member) =>
        isDescendantOrEqualExact(path, member.checkoutPath)
      ) ||
      (await realpath(dirname(path))) !== dirname(path)
    ) {
      return error
    }
    const file = relative(task, path)
    const link = await readlink(path)
    const project = await realpath(repo.path)
    const target = join(project, file)
    if (link !== target) {
      return error
    }
    const entries = await readTaskFolderLinkEntries(task, meta.taskFolderId)
    if (!entries?.has(file.split(sep).join('/'))) {
      return error
    }
    try {
      await realpath(path)
    } catch (cause) {
      if (isENOENT(cause) && (await readlink(path)) === target) {
        return new Error(
          translateMain(
            'editor.fileLoad.missingTaskLink',
            'The link “{{file}}” in task folder “{{task}}” points to a missing file: “{{target}}”. Open the project folder “{{project}}” and look for the file under its current name. Refreshing the task won’t rebuild the link.',
            { file, task, target, project }
          )
        )
      }
    }
  } catch {
    // An unverified link must keep the original read failure.
  }
  return error
}
