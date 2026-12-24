import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import {
  getRevealInFileManagerLabel,
  revealInFileManager
} from '@/lib/files/os-open/reveal-in-file-manager'
import { isRevealOrEditorOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import { showFileLinkOpenFailureToast } from '@/lib/files/open/file-link-open-failure-toast'
import { refuseStoppedWslHostFile } from '@/runtime/files/reads/runtime-file-wsl-host-open'
import type { LinkAction } from '@/components/link-actions/link-action-request'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import type { Translate } from '@/i18n/use-translate'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  getTerminalFileSystemOpenOwnerHostId,
  type TerminalFileContext
} from '../../host-files/terminal-file-path-mapping'
import {
  reportTerminalFileOpenError,
  resolveOrStatTerminalFile,
  statConfinedFile,
  type ResolvedTerminalOpenState,
  type TerminalFileOpenDeps
} from './terminal-file-open-deps'

/** Explorer can wake a stopped distro, so verify the final path on its host first. */
export async function resolveTerminalRevealTarget(
  fileContext: TerminalFileContext,
  mappedFilePath: string,
  deps: TerminalFileOpenDeps,
  isCurrentRequest: () => boolean
): Promise<Pick<ResolvedTerminalOpenState, 'fileContext' | 'mappedFilePath'> | null> {
  if (deps.confineTo) {
    // A host stat can follow symlinks without proving the target stayed in this folder.
    if (getTerminalFileSystemOpenOwnerHostId(fileContext) !== LOCAL_EXECUTION_HOST_ID) {
      return null
    }
    const stat = await statConfinedFile(deps.confineTo, mappedFilePath, isCurrentRequest, deps)
    return stat ? { fileContext, mappedFilePath } : null
  }
  try {
    return await resolveOrStatTerminalFile(
      fileContext,
      deps.worktreeId,
      deps.worktreePath,
      mappedFilePath,
      { ...deps, hostFileOnly: true, existenceOnly: true, allowOutsideDirectory: true },
      true,
      isCurrentRequest
    )
  } catch (error) {
    reportTerminalFileOpenError(error, isCurrentRequest, deps, fileContext, mappedFilePath)
    return null
  }
}

export function buildTerminalFileRevealRow(args: {
  fileContext: TerminalFileContext
  mappedPath: string
  deps: TerminalFileOpenDeps
  sourceOwner: HttpLinkSourceOwner | undefined
  systemOpenOwnerHostId: ExecutionHostId | null
  isWorktreeRoot: boolean
  t: Translate
}): LinkAction | null {
  const { fileContext, mappedPath, deps, sourceOwner, systemOpenOwnerHostId, isWorktreeRoot, t } =
    args
  // Omit remote reveal: rows have no disabled state and the file manager only shows local or Windows-reachable WSL files.
  const revealOwner =
    sourceOwner?.kind === 'local'
      ? LOCAL_EXECUTION_HOST_ID
      : sourceOwner?.kind === 'runtime' && sourceOwner.runtimeEnvironmentId.trim()
        ? toRuntimeExecutionHostId(sourceOwner.runtimeEnvironmentId.trim())
        : 'unresolved'
  const canReveal =
    !isWorktreeRoot &&
    (!deps.confineTo || revealOwner === LOCAL_EXECUTION_HOST_ID) &&
    revealOwner === systemOpenOwnerHostId &&
    (sourceOwner?.kind !== 'runtime' ||
      sourceOwner.executionHostId === undefined ||
      sourceOwner.executionHostId === revealOwner) &&
    !isRevealOrEditorOpenBlocked(revealOwner)
  if (!canReveal) {
    return null
  }
  // Why the shared reveal: it selects a folder (or a macOS .app bundle) in its parent, never opens it.
  return {
    external: true,
    label: getRevealInFileManagerLabel(t),
    run: async () => {
      const isCurrentRequest = beginLinkOpenRequest()
      if (refuseStoppedWslHostFile(fileContext, mappedPath, true)) {
        return
      }
      if (revealOwner === LOCAL_EXECUTION_HOST_ID && !deps.confineTo) {
        return revealInFileManager(mappedPath, revealOwner)
      }
      const target = await resolveTerminalRevealTarget(
        fileContext,
        mappedPath,
        {
          ...deps,
          onOpenFailure:
            deps.onOpenFailure ?? ((failure) => showFileLinkOpenFailureToast(mappedPath, failure))
        },
        isCurrentRequest
      )
      if (
        !target ||
        !isCurrentRequest() ||
        getTerminalFileSystemOpenOwnerHostId(target.fileContext) !== revealOwner ||
        refuseStoppedWslHostFile(fileContext, target.mappedFilePath, true)
      ) {
        return
      }
      await revealInFileManager(target.mappedFilePath, revealOwner)
    }
  }
}
