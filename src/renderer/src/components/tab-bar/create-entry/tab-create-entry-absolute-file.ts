import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import {
  getTabEntryCannotOpenDirectoryMessage,
  getTabEntryFileNotFoundMessage
} from './tab-create-entry-copy'
import { getRelativePathInsideRoot } from '@/lib/path'
import { hostAbsentRefusal } from '@/lib/files/open/host-file-refusal'
import { hostSavesGrantedFiles } from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { toWorktreeRelativePath } from '../../../../../shared/terminal/links/terminal-links'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { isUncHostAccessCancelledError } from '../../../../../shared/file-access/local-file-access'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  validateNewTabEntryAbsolutePath,
  type TabEntryLocalPlatform
} from './tab-create-entry-path-validation'
import type {
  statUserOpenedPath,
  UserOpenedPathStat
} from '@/lib/files/access/user-opened-local-path'

type AbsoluteFileOperations = {
  assertAbsolutePathAllowed: () => void
  openFile: (
    file: Omit<OpenFile, 'id' | 'isDirty'>,
    options?: { preview?: boolean; targetGroupId?: string }
  ) => void
  statUserOpenedPath: typeof statUserOpenedPath
}

export async function openAbsoluteTabEntryFile(args: {
  assertCurrent: () => void
  context: RuntimeFileOperationArgs
  groupId: string
  operations: AbsoluteFileOperations
  filePath: string
  localPlatform: TabEntryLocalPlatform | undefined
  worktreeId: string
  worktreePath: string
}): Promise<void> {
  const filePath = validateNewTabEntryAbsolutePath(args.filePath, args.localPlatform)
  args.operations.assertAbsolutePathAllowed()
  const target = args.context.target
  if (target.kind === 'environment') {
    const { environmentId } = target
    const resolved = await callRuntimeRpc(target, 'files.resolveTerminalPath', {
      worktree: toRuntimeWorktreeSelector(args.worktreeId),
      pathText: filePath
    })
    const absolutePath = resolved.absolutePath ?? filePath
    if (resolved.exists && resolved.isDirectory) {
      throw new Error(getTabEntryCannotOpenDirectoryMessage(filePath))
    }
    const grant = resolved.openTarget?.kind === 'absolute-file' ? resolved.openTarget : null
    if (
      !grant &&
      !resolved.exists &&
      getRelativePathInsideRoot(absolutePath, args.worktreePath) === null
    ) {
      throw await hostAbsentRefusal(environmentId, absolutePath)
    }
    if (resolved.openTarget?.kind === 'unsupported') {
      throw new Error(resolved.openTarget.reason)
    }
    if (!grant && (!resolved.exists || resolved.relativePath === null)) {
      throw new Error(getTabEntryFileNotFoundMessage(filePath))
    }
    const readOnly =
      grant !== null && (grant.readOnly === true || !(await hostSavesGrantedFiles(environmentId)))
    args.assertCurrent()
    args.operations.assertAbsolutePathAllowed()
    const openedPath = grant?.absolutePath ?? absolutePath
    args.operations.openFile(
      {
        filePath: openedPath,
        relativePath: grant ? openedPath : (resolved.relativePath ?? openedPath),
        worktreeId: args.worktreeId,
        runtimeEnvironmentId: environmentId,
        // A host file outside its workspaces is readable only through the grant it issued.
        ...(grant ? { terminalArtifactGrantId: grant.grantId } : {}),
        ...(readOnly ? { readOnly } : {}),
        language: detectLanguage(openedPath),
        mode: 'edit'
      },
      { preview: false, targetGroupId: args.groupId }
    )
    return
  }
  let stat: UserOpenedPathStat
  try {
    stat = await args.operations.statUserOpenedPath(args.context, filePath)
  } catch (error) {
    if (isUncHostAccessCancelledError(error)) {
      return
    }
    throw new Error(getTabEntryFileNotFoundMessage(filePath))
  }
  args.assertCurrent()
  if (stat.isDirectory) {
    throw new Error(getTabEntryCannotOpenDirectoryMessage(filePath))
  }
  args.operations.assertAbsolutePathAllowed()

  args.operations.openFile(
    {
      filePath,
      // Why: a project link out of the project keeps its absolute path, so it reads as user-named.
      relativePath: stat.escapesWorktree
        ? filePath
        : toWorktreeRelativePath(filePath, args.worktreePath, {
            foldUnicode: worktreeHostFoldsUnicodeSpellings(args.worktreeId, args.worktreePath)
          }) || filePath,
      worktreeId: args.worktreeId,
      language: detectLanguage(filePath),
      mode: 'edit'
    },
    { preview: false, targetGroupId: args.groupId }
  )
}
