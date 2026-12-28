import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import { takeRecentFilePickWake } from '@/lib/workspace/activation/workspace-switch-user-act'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useWorktreeHostConnection } from '@/lib/workspace/ownership/worktree-host-connection-phase'
import { selectWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { useRuntimeHostConfirmedConnected } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import type { WslHostConnectionState } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { displayIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { isFileTooLargeMessage } from '../../../../../shared/file-write/file-write-disk-precondition'
import { isUncHostAccessCancelledMessage } from '../../../../../shared/file-access/local-file-access'
import {
  WORKTREE_HOST_SELECTOR_NOT_FOUND_CODE,
  WORKTREE_HOST_UNRESOLVED_CODE,
  WORKTREE_HOST_UNRESOLVED_ERROR,
  WORKTREE_OWNER_NOT_READY_ERROR,
  WORKTREE_OWNER_UNREACHABLE_ERROR,
  type EditorPanelFileContentLoader,
  type FileContent
} from './editor-panel-content-types'

export const FILE_LOAD_RETRY_DELAYS_MS = [250, 1000, 2500]
// Poll unresolved local owner state without network calls; bound the wait to two minutes, then require explicit Retry.
export const OWNER_NOT_READY_RETRY_DELAY_MS = 750
export const OWNER_NOT_READY_RETRY_LIMIT = 160

function isOwnerNotReadyError(message: string): boolean {
  return message === WORKTREE_OWNER_NOT_READY_ERROR
}

// Shared matching accepts codes on code/message fields or transport-wrapped text; message equality misses valid host failures.
export function isHostSelectorNotFoundError(
  failure: Pick<FileContent, 'loadError' | 'loadErrorCode'>
): boolean {
  return hasRuntimeRpcErrorCode(
    { code: failure.loadErrorCode, message: failure.loadError },
    WORKTREE_HOST_SELECTOR_NOT_FOUND_CODE
  )
}

type UseEditorPanelFileLoadRetryParams = {
  activeFile: OpenFile | null
  isVisible: boolean
  fileContents: Record<string, FileContent>
  fileLoadRetryAttemptsRef: MutableRefObject<Record<string, number>>
  loadFileContent: EditorPanelFileContentLoader
  openFilesRef: MutableRefObject<OpenFile[]>
  setFileContents: Dispatch<SetStateAction<Record<string, FileContent>>>
}

export function shouldRetryFileLoadError(message: string, code?: string): boolean {
  // Automatic backoff must not restart an exhausted budget.
  if (message === WORKTREE_OWNER_UNREACHABLE_ERROR || code === WORKTREE_HOST_UNRESOLVED_CODE) {
    return false
  }
  const lower = message.toLowerCase()
  return (
    !lower.includes('access denied') &&
    !lower.includes('enoent') &&
    !lower.includes('no such file') &&
    !isUncHostAccessCancelledMessage(message) &&
    !isFileTooLargeMessage(displayIpcErrorMessage(message) ?? message)
  )
}

/**
 * A WSL host's connection in the SSH phase's terms, so a read that failed while it was down waits
 * for it and retries once it answers. Null for any other host.
 */
export function wslHostRetryConnection(
  environmentId: string | null,
  state: WslHostConnectionState | undefined
): { targetId: string; connecting: boolean; connectedEpoch: string | null } | null {
  if (!environmentId || state === undefined) {
    return null
  }
  return {
    targetId: `wsl:${environmentId}`,
    connecting: state === 'connecting' || state === 'reconnecting',
    // Per host, not per connection: main publishes connecting before every ready, which re-arms it.
    connectedEpoch: state === 'ready' ? `wsl:${environmentId}` : null
  }
}

export function useEditorPanelFileLoadRetry({
  activeFile,
  isVisible,
  fileContents,
  fileLoadRetryAttemptsRef,
  loadFileContent,
  openFilesRef,
  setFileContents
}: UseEditorPanelFileLoadRetryParams): void {
  const activeFileLoadRetryId = activeFile?.id ?? null
  const activeFileLoadError = activeFileLoadRetryId
    ? fileContents[activeFileLoadRetryId]?.loadError
    : undefined
  const activeFileLoadErrorCode = activeFileLoadRetryId
    ? fileContents[activeFileLoadRetryId]?.loadErrorCode
    : undefined
  const hostConnection = useWorktreeHostConnection(activeFile?.worktreeId ?? null)
  const runtimeEnvironmentId = useAppStateValue((state) =>
    selectWorkspaceRuntimeEnvironmentId(state, activeFile?.worktreeId)
  )
  const wslHostState = useAppStateValue((state) =>
    runtimeEnvironmentId ? state.wslHostStatuses[runtimeEnvironmentId]?.state : undefined
  )
  // An SSH target keeps its own signal; only a workspace with none reads its WSL host.
  const wslHost =
    hostConnection.phase === 'local'
      ? wslHostRetryConnection(runtimeEnvironmentId, wslHostState)
      : null
  const hostTargetId = wslHost?.targetId ?? hostConnection.targetId
  const hostConnecting = wslHost?.connecting ?? hostConnection.phase === 'connecting'
  const connectedHostEpoch = wslHost ? wslHost.connectedEpoch : hostConnection.connectedEpoch
  const serverConnected = useRuntimeHostConfirmedConnected(runtimeEnvironmentId)
  const seenHostRef = useRef({ targetId: hostTargetId, connectedEpoch: connectedHostEpoch })
  const hostKey = hostTargetId ?? runtimeEnvironmentId
  // The host that returned while the editor was hidden, whichever file is active by the time it is shown.
  const returnedWhileHiddenRef = useRef<string | null>(null)

  const reload = useCallback(
    (fileId: string, failedWith: string, nextRetryCount: number): void => {
      const currentFile = openFilesRef.current.find((file) => file.id === fileId)
      if (
        !currentFile ||
        (currentFile.mode !== 'edit' && currentFile.mode !== 'markdown-preview')
      ) {
        return
      }
      fileLoadRetryAttemptsRef.current[fileId] = nextRetryCount
      setFileContents((prev) => {
        if (prev[currentFile.id]?.loadError !== failedWith) {
          return prev
        }
        const next = { ...prev }
        delete next[currentFile.id]
        return next
      })
      void loadFileContent(
        currentFile.filePath,
        currentFile.id,
        currentFile.worktreeId,
        currentFile.relativePath,
        // A click while the refused read still ran counts for its retry.
        takeRecentFilePickWake(fileId, currentFile.worktreeId) ? { wakeWslDistro: true } : undefined
      )
    },
    [fileLoadRetryAttemptsRef, loadFileContent, openFilesRef, setFileContents]
  )
  // A fresh connection can recover failed reads even after their earlier retry budget expired.
  const recoversOnConnect =
    activeFileLoadError !== undefined &&
    (activeFileLoadError === WORKTREE_OWNER_UNREACHABLE_ERROR ||
      shouldRetryFileLoadError(activeFileLoadError, activeFileLoadErrorCode))

  // Why: while it starts, a WSL host is paired anew; a read then fails and spends its retries. Ready re-arms it below.
  const waitsForWslHost = wslHost !== null && wslHost.connectedEpoch === null
  // Any paired host: also covers a new pairing that is proven only after the retries ran out.
  useEffect(() => {
    if (
      waitsForWslHost ||
      !runtimeEnvironmentId ||
      (isVisible && (!activeFileLoadRetryId || !activeFileLoadError || !recoversOnConnect))
    ) {
      return
    }
    return subscribeRuntimeHostContactRegained(runtimeEnvironmentId, () => {
      if (!isVisible) {
        returnedWhileHiddenRef.current = hostKey
      } else if (activeFileLoadRetryId && activeFileLoadError) {
        reload(activeFileLoadRetryId, activeFileLoadError, 0)
      }
    })
  }, [
    activeFileLoadError,
    activeFileLoadRetryId,
    hostKey,
    isVisible,
    recoversOnConnect,
    reload,
    runtimeEnvironmentId,
    waitsForWslHost
  ])

  useEffect(() => {
    // Why the same target: switching to a file on another host is not that host connecting.
    const hostJustConnected =
      connectedHostEpoch !== null &&
      seenHostRef.current.targetId === hostTargetId &&
      seenHostRef.current.connectedEpoch !== connectedHostEpoch
    seenHostRef.current = { targetId: hostTargetId, connectedEpoch: connectedHostEpoch }
    if (!isVisible) {
      if (hostJustConnected) {
        returnedWhileHiddenRef.current = hostKey
      }
      return
    }
    if (!activeFileLoadRetryId || !activeFileLoadError) {
      returnedWhileHiddenRef.current = null
      return
    }
    // Why: the connected transition below re-arms the read, so waiting spends no budget.
    if (hostConnecting) {
      return
    }
    const returnedWhileHidden =
      hostKey !== null &&
      returnedWhileHiddenRef.current === hostKey &&
      (connectedHostEpoch !== null || (hostTargetId === null && serverConnected))
    if ((hostJustConnected || returnedWhileHidden) && recoversOnConnect) {
      returnedWhileHiddenRef.current = null
      reload(activeFileLoadRetryId, activeFileLoadError, 0)
      return
    }
    if (!shouldRetryFileLoadError(activeFileLoadError, activeFileLoadErrorCode)) {
      return
    }
    const ownerNotReady = isOwnerNotReadyError(activeFileLoadError)
    const retryCount = fileLoadRetryAttemptsRef.current[activeFileLoadRetryId] ?? 0
    const retryLimit = ownerNotReady
      ? OWNER_NOT_READY_RETRY_LIMIT
      : FILE_LOAD_RETRY_DELAYS_MS.length
    if (retryCount >= retryLimit) {
      // End exhausted retries without closing: unresolved ownership does not prove deletion and must preserve drafts until explicit Retry/close.
      const terminalFailure: Pick<FileContent, 'loadError' | 'loadErrorCode'> | null = ownerNotReady
        ? { loadError: WORKTREE_OWNER_UNREACHABLE_ERROR }
        : isHostSelectorNotFoundError({
              loadError: activeFileLoadError,
              loadErrorCode: activeFileLoadErrorCode
            })
          ? {
              loadError: WORKTREE_HOST_UNRESOLVED_ERROR,
              loadErrorCode: WORKTREE_HOST_UNRESOLVED_CODE
            }
          : null
      if (terminalFailure) {
        setFileContents((prev) => {
          if (prev[activeFileLoadRetryId]?.loadError !== activeFileLoadError) {
            return prev
          }
          return {
            ...prev,
            [activeFileLoadRetryId]: { content: '', isBinary: false, ...terminalFailure }
          }
        })
      }
      return
    }
    const delayMs = ownerNotReady
      ? OWNER_NOT_READY_RETRY_DELAY_MS
      : (FILE_LOAD_RETRY_DELAYS_MS[retryCount] ?? FILE_LOAD_RETRY_DELAYS_MS[0])
    const timeoutId = window.setTimeout(
      () => reload(activeFileLoadRetryId, activeFileLoadError, retryCount + 1),
      delayMs
    )
    return () => window.clearTimeout(timeoutId)
  }, [
    activeFileLoadRetryId,
    activeFileLoadError,
    activeFileLoadErrorCode,
    connectedHostEpoch,
    hostConnecting,
    hostKey,
    hostTargetId,
    fileLoadRetryAttemptsRef,
    isVisible,
    recoversOnConnect,
    reload,
    serverConnected,
    setFileContents
  ])
}
