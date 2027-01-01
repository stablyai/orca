import { toast } from 'sonner'
import {
  isWindowsAbsolutePathLike,
  resolveRuntimePath
} from '#shared/file-access/cross-platform-path'
import { translate } from '@/i18n/i18n'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { showFileLinkOpenFailureToast } from '@/lib/files/open/file-link-open-failure-toast'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { getFixedWorkspaceOperationRoute } from '@/lib/workspace/ownership/fixed-workspace-operation-route'
import { resolveWorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
import { createNewTerminalTab } from '@/lib/workspace/tabs/terminal-tab-create'
import { refuseStoppedWslHostFile } from '@/runtime/files/reads/runtime-file-wsl-host-open'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { useAppStore } from '@/store/index'
import type { TerminalFileContext } from '../../host-files/terminal-file-path-mapping'
import {
  isLiveCwdLink,
  reportTerminalFileOpenError,
  statConfinedFile,
  type TerminalFileOpenDeps
} from './terminal-file-open-deps'

function terminalMatchesLink(context: TerminalFileContext, worktreeId: string): boolean {
  const state = useAppStore.getState()
  const route =
    getFixedWorkspaceOperationRoute(worktreeId, state) ??
    resolveWorktreeOperationRoute(state, worktreeId)
  return Boolean(
    worktreeId &&
    context.sourceHostResolved &&
    route &&
    route.runtimeEnvironmentId === runtimeTargetEnvironmentId(context.target) &&
    (route.runtimeEnvironmentId || getConnectionId(worktreeId) === (context.connectionId ?? null))
  )
}

export async function openTerminalForFileLink(
  path: string,
  context: TerminalFileContext,
  deps: TerminalFileOpenDeps
): Promise<void> {
  const current = beginLinkOpenRequest()
  const { worktreeId } = deps
  const fail = (): void => {
    if (current()) {
      toast.error(
        translate(
          'auto.store.slices.worktrees.localBaseRefUnshallowFailed',
          'Could not open a terminal for this workspace'
        )
      )
    }
  }
  const onOpenFailure =
    deps.onOpenFailure ?? ((failure) => showFileLinkOpenFailureToast(path, failure))
  if (!terminalMatchesLink(context, worktreeId)) {
    fail()
    return
  }
  try {
    if (refuseStoppedWslHostFile(context, path, true)) {
      return
    }
    await deps.wakeHost?.()
    let absolutePath = path
    let isDirectory: boolean
    if (deps.confineTo) {
      if (!(await statConfinedFile(deps.confineTo, path, current, { ...deps, onOpenFailure }))) {
        return
      }
      isDirectory = false
    } else if (context.target.kind === 'environment') {
      // Ask only the emitting host, including for folders outside its workspaces.
      const live = isLiveCwdLink(deps)
      const resolved = await callRuntimeRpc(context.target, 'files.resolveTerminalPath', {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        pathText: live ? deps.relativeLinkPath : path,
        ...(live && deps.relativeLinkCwd ? { cwd: deps.relativeLinkCwd } : {}),
        ...(deps.terminalHandle ? { terminal: deps.terminalHandle } : {}),
        crossWorkspace: true,
        existenceOnly: true,
        forSave: false
      })
      if (
        !resolved.exists ||
        !resolved.absolutePath ||
        resolved.openTarget?.kind === 'unsupported'
      ) {
        if (current()) {
          onOpenFailure({ verdict: resolved.exists ? 'unavailable' : 'missing' })
        }
        return
      }
      absolutePath = resolved.absolutePath
      isDirectory = resolved.isDirectory
    } else {
      isDirectory = (await statUserOpenedPath(context, path)).isDirectory
    }
    if (!current()) {
      return
    }
    const windows = isWindowsAbsolutePathLike(absolutePath)
    if ((!windows && !absolutePath.startsWith('/')) || !terminalMatchesLink(context, worktreeId)) {
      fail()
      return
    }
    createNewTerminalTab(worktreeId, undefined, {
      startupCwd: isDirectory
        ? absolutePath
        : resolveRuntimePath(absolutePath, '..', windows ? 'windows' : 'posix'),
      onSettled: (started) => {
        if (!started) {
          fail()
        }
      }
    })
  } catch (error) {
    reportTerminalFileOpenError(error, current, { onOpenFailure }, context, path)
  }
}
