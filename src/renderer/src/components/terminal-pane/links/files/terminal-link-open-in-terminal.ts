import {
  isPosixAbsolutePath,
  isWindowsAbsolutePathLike
} from '#shared/file-access/cross-platform-path'
import { parentHostBrowsePath } from '#shared/file-access/host-browse-paths'
import type { LinkAction } from '@/components/link-actions/link-action-request'
import type { Translate } from '@/i18n/use-translate'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { showFileLinkOpenFailureToast } from '@/lib/files/open/file-link-open-failure-toast'
import { statHostTerminalPath } from '@/lib/files/open/terminal-host-workspace-file'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { getFixedWorkspaceOperationRoute } from '@/lib/workspace/ownership/fixed-workspace-operation-route'
import { resolveWorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
import { createNewTerminalTab } from '@/lib/workspace/tabs/terminal-tab-create'
import { refuseStoppedWslHostFile } from '@/runtime/files/reads/runtime-file-wsl-host-open'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import type { TerminalFileContext } from '../../host-files/terminal-file-path-mapping'
import {
  isLiveCwdLink,
  reportTerminalFileOpenError,
  type TerminalFileOpenDeps
} from './terminal-file-open-deps'
import { terminalFileSourceHost } from './terminal-worktree-path-link'

export function openInTerminalLinkAction(
  path: string,
  context: TerminalFileContext,
  deps: TerminalFileOpenDeps,
  t: Translate
): LinkAction | null {
  const { worktreeId } = deps
  // A confined attachment authorizes opening that file only, never its parent folder.
  if (deps.confineTo || !worktreeId || !context.sourceHostResolved) {
    return null
  }
  const state = useAppStore.getState()
  const executionHostId = terminalFileSourceHost(state, context)
  if (!executionHostId || workspaceMemberReason(state, worktreeId)) {
    return null
  }
  const environmentId = runtimeTargetEnvironmentId(context.target)
  const cwdPairing = captureRuntimeTargetPairing(context.target)
  // A workspace id can exist on two computers. Recheck its owner after the stat.
  const canLaunch = () => {
    const current = useAppStore.getState()
    const route =
      getFixedWorkspaceOperationRoute(worktreeId, current) ??
      resolveWorktreeOperationRoute(current, worktreeId)
    return (
      cwdPairing.isCurrent() &&
      route?.runtimeEnvironmentId === environmentId &&
      route.executionHostId === executionHostId &&
      !workspaceMemberReason(current, worktreeId)
    )
  }
  return {
    label: t('auto.components.right.sidebar.FileExplorerRow.e887fa4b2e', 'Open in Terminal'),
    run: async () => {
      const isCurrent = beginLinkOpenRequest()
      const onOpenFailure: NonNullable<TerminalFileOpenDeps['onOpenFailure']> =
        deps.onOpenFailure ?? ((failure) => showFileLinkOpenFailureToast(path, failure))
      const unavailable = () => onOpenFailure({ verdict: 'unavailable' })
      if (!canLaunch()) {
        unavailable()
        return
      }
      if (refuseStoppedWslHostFile(context, path, true)) {
        return
      }
      let target
      try {
        if (deps.wakeHost) {
          await deps.wakeHost()
          if (!isCurrent()) {
            return
          }
          if (!canLaunch()) {
            unavailable()
            return
          }
        }
        target = environmentId
          ? await statHostTerminalPath(
              context,
              isLiveCwdLink(deps) ? deps.relativeLinkPath : path,
              {
                terminalHandle: deps.terminalHandle,
                cwd: deps.relativeLinkCwd,
                timeoutMs: 15_000
              }
            )
          : { absolutePath: path, ...(await statUserOpenedPath(context, path)) }
      } catch (error) {
        reportTerminalFileOpenError(error, isCurrent, { onOpenFailure }, context, path)
        return
      }
      if (!isCurrent()) {
        return
      }
      if (!target) {
        onOpenFailure({ verdict: 'missing' })
        return
      }
      const { absolutePath, isDirectory } = target
      const windows = isWindowsAbsolutePathLike(absolutePath)
      if ((!windows && !isPosixAbsolutePath(absolutePath)) || !canLaunch()) {
        unavailable()
        return
      }
      const startupCwd = isDirectory
        ? absolutePath
        : parentHostBrowsePath(absolutePath, windows ? 'win32' : 'posix')
      const outcome = activateAndRevealWorkspaceWithOutcome(worktreeId, {
        executionHostId,
        providesInitialSurface: true
      })
      if ('refused' in outcome) {
        if (!outcome.refused.failureNotified) {
          unavailable()
        }
        return
      }
      createNewTerminalTab(worktreeId, undefined, {
        startupCwd,
        // A newer link can supersede this click even while the same host wakes.
        cwdPairing: { ...cwdPairing, isCurrent: () => isCurrent() && canLaunch() },
        onSettled: (started) => {
          if (!started && isCurrent()) {
            unavailable()
          }
        }
      })
    }
  }
}
