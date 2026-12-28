import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  showWslHostFileOpenFailedToast,
  WslHostFileOpenStoppedError
} from '@/runtime/files/reads/runtime-file-wsl-host-open'
import { selectStoppedWslDistro } from '@/runtime/hosts/wsl/wsl-host-stopped-status'
import { useAppStore } from '@/store/index'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'
import { showFileLinkUnresolvedToast } from '@/lib/files/open/native-chat-file-link-toasts'

/**
 * The open's own calls wake only the focused workspace's host, and this chat's is local. A failed
 * wake is left to those calls, which say why.
 */
export function wakeWslMovedChatHost(environmentId: string): () => Promise<void> {
  return async () => {
    if (useAppStore.getState().wslHostStatuses[environmentId]?.state === 'ready') {
      return
    }
    await callRuntimeRpc({ kind: 'environment', environmentId }, 'ui.get', undefined, {
      wake: true,
      skipCompatibilityCheck: true,
      timeoutMs: 60_000
    }).catch(() => undefined)
  }
}

/** Says why a chat link names no file to open. */
export function reportUnresolvedChatFileLink(
  pathText: string,
  { wslMove, runtimeEnvironmentId }: NativeChatFileLinkContext
): void {
  if (!wslMove || wslMove.isProjectListed) {
    showFileLinkUnresolvedToast(pathText)
    return
  }
  const stopped = selectStoppedWslDistro(useAppStore.getState(), runtimeEnvironmentId)
  showWslHostFileOpenFailedToast(
    stopped && runtimeEnvironmentId
      ? new WslHostFileOpenStoppedError(runtimeEnvironmentId, stopped)
      : new Error(
          translate(
            'components.native-chat.fileLinks.movedProjectUnavailable',
            "{{project}} was moved to {{distro}}, but Orca can't find it there.",
            { project: wslMove.projectName, distro: wslMove.distro }
          )
        ),
    basename(pathText)
  )
}
