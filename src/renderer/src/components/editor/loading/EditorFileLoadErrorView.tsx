import { AlertCircle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { sourceChangedLine } from '@/ssh/ssh-host-delta-move-status-copy'
import { useWorktreeHostConnection } from '@/lib/workspace/ownership/worktree-host-connection-phase'
import { formatFileLoadErrorMessage } from './file-load-error-copy'
import { displayIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isFileTooLargeCodeMessage } from '../../../../../shared/file-write/file-write-disk-precondition'
import {
  WORKTREE_HOST_UNRESOLVED_CODE,
  WORKTREE_OWNER_NOT_READY_ERROR,
  WORKTREE_OWNER_UNREACHABLE_ERROR
} from './editor-panel-content-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { wslBridgeOfflineRefusal } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { useErrorBesideWslBridgeOfflineStrip } from '../../wsl-move/wsl-bridge-offline-strip-shown'
import { useWslHostReadOutage } from '../../wsl-host-stopped/use-stopped-wsl-host'
import { WslHostStoppedNotice } from '../../wsl-host-stopped/WslHostStoppedNotice'

// Localize by machine code; stored English remains readable for logs without coupling upstream state checks to UI language.
function localizeFileLoadError(
  message: string,
  code: string | undefined,
  t: Translate = translate
): string {
  if (code === WORKTREE_HOST_UNRESOLVED_CODE) {
    return t(
      'editor.fileLoad.hostUnresolved',
      "The host couldn't find this file's workspace. It may have been removed, or the host may not know about it yet. Retry, or close this tab from the tab strip."
    )
  }
  if (message === WORKTREE_OWNER_NOT_READY_ERROR) {
    return t(
      'editor.fileLoad.hostConnecting',
      'Connecting to the remote host… retrying once the workspace is ready.'
    )
  }
  if (message === WORKTREE_OWNER_UNREACHABLE_ERROR) {
    return t(
      'editor.fileLoad.hostUnreachable',
      "Couldn't reach the remote host. Check the connection, then retry."
    )
  }
  // Keep IPC wrappers in stored errors for classifiers; strip them only for display.
  const displayed = displayIpcErrorMessage(message, t) ?? message
  if (isFileTooLargeCodeMessage(displayed)) {
    return t('editor.fileLoad.remoteTooLarge', 'This file is too large to open from its host.')
  }
  return displayed
}

/** Nothing serves such a workspace before its project moves, so a retry cannot help. */
function useIsOnHostWithUnmovedProjects(worktreeId: string | undefined): boolean {
  const { targetId, environmentId } = useWorktreeHostConnection(worktreeId ?? null)
  return useAppStoreKey(
    'sshConnectionStates',
    (states) =>
      targetId !== null &&
      environmentId === null &&
      states.get(targetId)?.unmovedProjectsServerId !== undefined
  )
}

// Leave close to the tab strip: this view also serves synthetic conflict rows and cannot enforce pin, shared-reference or unsaved-change rules.
export function EditorFileLoadErrorView({
  changesMode,
  message,
  code,
  worktreeId,
  onRetry,
  onHostStarted
}: {
  changesMode?: boolean
  message: string
  code?: string
  /** The file's workspace; a stopped or still-connecting WSL host there gets its notice instead of this error. */
  worktreeId?: string
  onRetry: () => void
  /** Reloads after Start without asking to wake again: the click already booted the host. */
  onHostStarted?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const wslHostOutage = useWslHostReadOutage(worktreeId)
  const isUntilMoved = useIsOnHostWithUnmovedProjects(worktreeId)
  const bridgeOffline = useAppStoreKey('wslBridgeOffline')
  // An offline project's file can't be read here at all; its workspace's strip says what to do.
  const offlineRefusal = bridgeOffline && wslBridgeOfflineRefusal(message) !== null
  const shownMessage = useErrorBesideWslBridgeOfflineStrip(worktreeId, message)
  if (wslHostOutage) {
    return (
      <div className="flex h-full items-center justify-center bg-editor-surface p-6 text-sm">
        <WslHostStoppedNotice
          environmentId={wslHostOutage.environmentId}
          distro={wslHostOutage.distro}
          connecting={wslHostOutage.connecting}
          size="sm"
          onStarted={onHostStarted}
        />
      </div>
    )
  }
  return (
    <div
      className={cn(
        'flex h-full items-center justify-center bg-editor-surface text-sm text-muted-foreground',
        changesMode ? 'p-3' : 'p-6'
      )}
    >
      <div className="flex max-w-xl items-start gap-3 rounded-md border border-border bg-background p-4">
        <AlertCircle className="mt-0.5 size-4 flex-shrink-0 text-destructive" />
        <div className="min-w-0">
          <div className="font-medium text-foreground">
            {changesMode
              ? t('auto.components.editor.EditorViewToggle.4837f3f578', 'Changes')
              : t('auto.components.editor.EditorContent.39f018b052', 'Unable to load file')}
          </div>
          {isUntilMoved ? (
            <div className="mt-1 [overflow-wrap:anywhere]">{sourceChangedLine(t).text}</div>
          ) : shownMessage !== null ? (
            <div
              className={cn(
                'mt-1 [overflow-wrap:anywhere]',
                changesMode && 'max-h-20 overflow-y-auto scrollbar-editor select-text'
              )}
            >
              {formatFileLoadErrorMessage(localizeFileLoadError(shownMessage, code, t))}
            </div>
          ) : null}
          {offlineRefusal || isUntilMoved ? null : (
            <Button type="button" variant="outline" size="sm" className="mt-3" onClick={onRetry}>
              <RefreshCw className="size-3.5" />
              {t('auto.components.editor.EditorContent.2a512bb46a', 'Retry')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
