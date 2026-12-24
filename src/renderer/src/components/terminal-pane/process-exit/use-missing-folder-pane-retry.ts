import { useCallback, useEffect, useRef } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  extractMissingWorkingDirectoryPath,
  isMissingWorkingDirectoryOnlyError
} from '../../../../../shared/terminal/pty/lifecycle/missing-working-directory-message'
import type { TerminalErrorsByPaneId } from '../errors/terminal-error-accumulation'
import type { PtyConnectionDeps } from '../pty-connection/pty-connection-deps'

const MISSING_FOLDER_POLL_INTERVAL_MS = 2_500

type PendingMissingFolderPane = {
  folder: string
  token: symbol
}

function extractMissingFolderFromPaneErrors(
  errors: TerminalErrorsByPaneId[number]
): string | null {
  if (errors.length === 0) {
    return null
  }
  let folder: string | null = null
  for (const entry of errors) {
    if (!isMissingWorkingDirectoryOnlyError(entry.message)) {
      return null
    }
    const entryFolder = extractMissingWorkingDirectoryPath(entry.message)
    if (!entryFolder) {
      return null
    }
    if (folder !== null && folder !== entryFolder) {
      return null
    }
    folder = entryFolder
  }
  return folder
}

/**
 * Watches panes refused because their working directory was missing or on an unmounted volume
 * (for example, a macOS external drive under `/Volumes/...` not yet mounted at startup).
 * Keeps tracking them even if the error toast is dismissed, and restarts each pane once its
 * folder reappears.
 */
export function useMissingFolderPaneRetry({
  terminalErrorsByPaneId,
  handleRestartPane,
  paneExists
}: {
  terminalErrorsByPaneId: TerminalErrorsByPaneId
  handleRestartPane: (
    paneId: number,
    startup: PtyConnectionDeps['startup'],
    options: { focus: boolean }
  ) => void
  paneExists: (paneId: number) => boolean
}): { forgetPane: (paneId: number) => void } {
  const pendingRef = useRef<Map<number, PendingMissingFolderPane>>(new Map())
  const checkingRef = useRef(false)
  const handleRestartPaneRef = useRef(handleRestartPane)
  const paneExistsRef = useRef(paneExists)
  handleRestartPaneRef.current = handleRestartPane
  paneExistsRef.current = paneExists

  const forgetPane = useCallback((paneId: number): void => {
    pendingRef.current.delete(paneId)
  }, [])

  // Record panes refused for a missing folder; keep them even if the toast is dismissed.
  // Drop a pane if it receives a different error or is removed from the layout.
  useEffect(() => {
    const pending = pendingRef.current
    for (const [paneId, errors] of Object.entries(terminalErrorsByPaneId)) {
      const id = Number(paneId)
      if (!Number.isInteger(id)) {
        continue
      }
      const folder = extractMissingFolderFromPaneErrors(errors)
      if (folder) {
        if (pending.get(id)?.folder !== folder) {
          pending.set(id, { folder, token: Symbol() })
        }
      } else {
        pending.delete(id)
      }
    }
    for (const paneId of pending.keys()) {
      if (!paneExistsRef.current(paneId)) {
        pending.delete(paneId)
      }
    }
  }, [terminalErrorsByPaneId])

  useEffect(() => {
    const checkPendingFolders = (): void => {
      if (checkingRef.current) {
        return
      }
      const pending = pendingRef.current
      if (pending.size === 0) {
        return
      }
      const pathExists = window.api?.shell?.pathExists
      if (typeof pathExists !== 'function') {
        return
      }
      checkingRef.current = true
      const entries = [...pending.entries()]
      void Promise.all(
        entries.map(async ([paneId, entry]) => {
          if (!paneExistsRef.current(paneId)) {
            pending.delete(paneId)
            return
          }
          try {
            const exists = await pathExists(entry.folder)
            if (!exists) {
              return
            }
            const current = pending.get(paneId)
            if (current?.token !== entry.token || current.folder !== entry.folder) {
              return
            }
            pending.delete(paneId)
            if (paneExistsRef.current(paneId)) {
              handleRestartPaneRef.current(paneId, undefined, { focus: false })
            }
          } catch {
            // Keep waiting while the volume is still unavailable or busy mounting.
          }
        })
      ).finally(() => {
        checkingRef.current = false
      })
    }

    return installWindowVisibilityInterval({
      run: checkPendingFolders,
      runOnVisible: checkPendingFolders,
      intervalMs: MISSING_FOLDER_POLL_INTERVAL_MS,
      slowWhileUnfocused: true
    })
  }, [])

  return { forgetPane }
}
