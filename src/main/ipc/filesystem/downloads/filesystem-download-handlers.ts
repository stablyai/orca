import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { randomUUID } from 'node:crypto'
import { open, writeFile } from 'node:fs/promises'
import { translateMain } from '../../../i18n/main-i18n'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { sanitizeLocalDownloadFilename } from './local-download-filename'
import { abortWhenRendererGone } from '../../renderer-requests/renderer-lifetime-abort'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import {
  cleanupLocalTransferPath,
  decodeDownloadedFileContent,
  DOWNLOAD_SESSION_TTL_MS,
  inspectDownloadDestination,
  promoteDownloadedFile,
  createSiblingTransferPath,
  type DownloadFileResult
} from './filesystem-download-promotion'

function validateRequiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} is required`)
  }
  return value
}

async function showRetainedLinkWarning(
  sender: Electron.WebContents,
  filePath: string
): Promise<void> {
  const options: Electron.MessageBoxOptions = {
    type: 'warning',
    message: translateMain('files.download.linkRetained', 'Download saved with a temporary link'),
    detail: translateMain(
      'files.download.linkRetainedDetail',
      'Orca couldn’t remove this temporary link. The file may remain accessible through it even after you delete the download.\n\n{{filePath}}',
      { filePath }
    )
  }
  const parent = sender.isDestroyed() ? null : BrowserWindow.fromWebContents(sender)
  await (parent && !parent.isDestroyed()
    ? dialog.showMessageBox(parent, options)
    : dialog.showMessageBox(options))
}

async function saveDownload(
  sender: Electron.WebContents,
  tempPath: string,
  destinationPath: string,
  existed: boolean
): Promise<void> {
  const warning = await promoteDownloadedFile(tempPath, destinationPath, existed)
  if (warning) {
    void showRetainedLinkWarning(sender, warning.retainedLink).catch((error: unknown) => {
      console.warn('[downloads] Could not display the temporary link warning', error)
    })
  }
}

export function registerFilesystemDownloadHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { downloadSessions, closeDownloadSession } = context

  ipc.handle(
    'fs:downloadFile',
    async (_event, args: { filePath?: string; connectionId?: string }): Promise<never> => {
      validateRequiredString(args?.filePath, 'filePath')
      const connectionId = validateRequiredString(args?.connectionId, 'connectionId')
      throw new SshHostNotServedError(connectionId)
    }
  )

  ipc.handle(
    'fs:saveDownloadedFile',
    async (
      event,
      args: { suggestedName?: string; content?: string; encoding?: 'utf8' | 'base64' }
    ): Promise<DownloadFileResult> => {
      const suggestedName = sanitizeLocalDownloadFilename(
        validateRequiredString(args?.suggestedName, 'suggestedName')
      )
      if (typeof args?.content !== 'string') {
        throw new Error('content is required')
      }
      const content = args.content
      const encoding = args?.encoding === 'base64' ? 'base64' : 'utf8'
      const parentWindow = BrowserWindow.fromWebContents(event.sender) ?? undefined
      const dialogResult = parentWindow
        ? await dialog.showSaveDialog(parentWindow, { defaultPath: suggestedName })
        : await dialog.showSaveDialog({ defaultPath: suggestedName })
      if (dialogResult.canceled || !dialogResult.filePath) {
        return { canceled: true }
      }

      const destinationPath = dialogResult.filePath
      const { existed } = await inspectDownloadDestination(destinationPath)
      const tempPath = createSiblingTransferPath(destinationPath, 'download')
      let promoted = false
      try {
        await writeFile(tempPath, decodeDownloadedFileContent(content, encoding))
        await saveDownload(event.sender, tempPath, destinationPath, existed)
        promoted = true
        return { canceled: false, destinationPath }
      } finally {
        if (!promoted) {
          await cleanupLocalTransferPath(tempPath)
        }
      }
    }
  )

  ipc.handle(
    'fs:startDownloadedFile',
    async (
      event,
      args: { suggestedName?: string }
    ): Promise<
      { canceled: true } | { canceled: false; transferId: string; destinationPath: string }
    > => {
      const suggestedName = sanitizeLocalDownloadFilename(
        validateRequiredString(args?.suggestedName, 'suggestedName')
      )
      if (event.sender.isDestroyed()) {
        return { canceled: true }
      }
      const lifetime = abortWhenRendererGone(event.sender)
      const transferId = randomUUID()
      const disposeRendererLifetime = (): void => {
        lifetime.signal.removeEventListener('abort', onRendererGone)
        lifetime.dispose()
      }
      const onRendererGone = (): void => {
        disposeRendererLifetime()
        void closeDownloadSession(transferId, true)
      }
      lifetime.signal.addEventListener('abort', onRendererGone, { once: true })
      let admitted = false
      let tempPath: string | null = null
      let handle: Awaited<ReturnType<typeof open>> | null = null
      try {
        const parentWindow = BrowserWindow.fromWebContents(event.sender) ?? undefined
        const dialogResult = parentWindow
          ? await dialog.showSaveDialog(parentWindow, { defaultPath: suggestedName })
          : await dialog.showSaveDialog({ defaultPath: suggestedName })
        if (lifetime.signal.aborted || dialogResult.canceled || !dialogResult.filePath) {
          return { canceled: true }
        }

        const destinationPath = dialogResult.filePath
        const { existed } = await inspectDownloadDestination(destinationPath)
        if (lifetime.signal.aborted) {
          return { canceled: true }
        }
        tempPath = createSiblingTransferPath(destinationPath, 'download')
        handle = await open(tempPath, 'wx')
        if (lifetime.signal.aborted) {
          return { canceled: true }
        }
        const cleanupTimer = setTimeout(() => {
          void closeDownloadSession(transferId, true)
        }, DOWNLOAD_SESSION_TTL_MS)
        if (typeof cleanupTimer.unref === 'function') {
          cleanupTimer.unref()
        }
        downloadSessions.set(transferId, {
          destinationPath,
          tempPath,
          destinationExisted: existed,
          handle,
          cleanupTimer,
          disposeRendererLifetime
        })
        admitted = true
        return { canceled: false, transferId, destinationPath }
      } finally {
        if (!admitted) {
          disposeRendererLifetime()
          await handle?.close().catch(() => {})
          await cleanupLocalTransferPath(tempPath)
        }
      }
    }
  )

  ipc.handle(
    'fs:appendDownloadedFileChunk',
    async (
      _event,
      args: { transferId?: string; contentBase64?: string }
    ): Promise<{ ok: true }> => {
      const transferId = validateRequiredString(args?.transferId, 'transferId')
      const contentBase64 = validateRequiredString(args?.contentBase64, 'contentBase64')
      const session = downloadSessions.get(transferId)
      if (!session) {
        throw new Error('Download session not found')
      }
      await session.handle.writeFile(Buffer.from(contentBase64, 'base64'))
      session.cleanupTimer.refresh()
      return { ok: true }
    }
  )

  ipc.handle(
    'fs:finishDownloadedFile',
    async (
      event,
      args: { transferId?: string }
    ): Promise<{ canceled: false; destinationPath: string }> => {
      const transferId = validateRequiredString(args?.transferId, 'transferId')
      const session = await closeDownloadSession(transferId, false)
      if (!session) {
        throw new Error('Download session not found')
      }
      let promoted = false
      try {
        await saveDownload(
          event.sender,
          session.tempPath,
          session.destinationPath,
          session.destinationExisted
        )
        promoted = true
        return { canceled: false, destinationPath: session.destinationPath }
      } finally {
        if (!promoted) {
          await cleanupLocalTransferPath(session.tempPath)
        }
      }
    }
  )

  ipc.handle(
    'fs:cancelDownloadedFile',
    async (_event, args: { transferId?: string }): Promise<{ ok: true }> => {
      const transferId = validateRequiredString(args?.transferId, 'transferId')
      await closeDownloadSession(transferId, true)
      return { ok: true }
    }
  )
}
