import {
  clipboardFormatSnapshot,
  writeClipboardBuffer,
  writeClipboardPng
} from './clipboard-formats'
import { app, clipboard, ipcMain, nativeImage } from 'electron'
import type { IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { saveRequestedClipboardImage } from './clipboard-image-save-request'
import { runProcess } from '@orca/process-host'
import { PATH_ACCESS_DENIED_MESSAGE } from '../../ipc/filesystem/access/filesystem-auth'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  assertTrustedClipboardSender,
  assertTrustedClipboardTextSender,
  isTrustedClipboardSender
} from './clipboard-ipc-sender-trust'
import { readClipboardPasteContent } from './clipboard-paste-content'
import type {
  ClipboardPasteContent,
  ReadClipboardPasteContentOptions
} from '../../../shared/clipboard/clipboard-paste-content'
import {
  assertClipboardTextWriteWithinLimitWithYield,
  assertClipboardTextWithinLimitWithYield,
  type ReadClipboardTextOptions
} from '../../../shared/clipboard/clipboard-text'
import {
  saveClipboardImageBufferAsTempFile,
  type SaveClipboardImageAsTempFileArgs
} from './clipboard-image-temp-file'
import {
  assertClipboardImageBase64LengthWithinLimit,
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit,
  type ClipboardImageThumbnail
} from '../../../shared/clipboard/clipboard-image'
import {
  writeFileToClipboard,
  type ClipboardFileDeps,
  type ClipboardFileResult
} from './clipboard-file-copy'
import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'
import {
  cleanupExpiredRemoteClipboardFiles,
  scheduleLegacyRemoteClipboardFileCleanup
} from './clipboard-remote-file-copy'
import { saveClipboardImageBufferInRuntime } from './clipboard-runtime-image-upload'
import { uploadPasteToAgentSessionAttachments } from '../../ipc/agent-attachments/agent-session-attachment-upload'
import { readClipboardImageSource } from './clipboard-image-source'
import { readClipboardPlainText } from './clipboard-plain-text-read'
import { buildClipboardImageThumbnail } from './clipboard-image-thumbnail'
import { readClipboardNativeImage } from './clipboard-native-image'
import { clipboardImagePngBytes } from './clipboard-image-png-encode'
import {
  ClipboardPublisherBusyError,
  publishClipboardOperation,
  publishClipboardText
} from './clipboard-text-publisher'
import { clearSecretFromClipboard } from './clipboard-secret-clear'
import { restoreNativeChatPastes } from '../../native-chat/paste-files/native-chat-paste-files'
import { savePastedTextAsFile, type SavePastedTextAsFileArgs } from './native-chat-pasted-text-file'
import { agentSessionPastedImageName } from '../../../shared/agent-session/agent-session-attachments'
import type { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'

type ClipboardWriteFileRequest = {
  filePath: string
  connectionId?: string
}

export type ClipboardHandlerOptions = {
  /** This machine's chat attachment store, after starting its chat host; null when it can't. */
  localChatAttachmentStore?: () => Promise<AgentSessionAttachmentStore | null>
  /** Resolves a regular file the user named by a gesture (a drop, a pasted file), as the window's
   *  `user-file` reads are; throws when refused. Absent: such paths are refused. */
  authorizeUserNamedFile?: (path: string) => Promise<string>
}

async function saveClipboardImageBufferForTarget(
  buffer: Buffer,
  args: SaveClipboardImageAsTempFileArgs | undefined,
  options: ClipboardHandlerOptions
): Promise<string> {
  assertClipboardImageByteLengthWithinLimit(buffer.byteLength)
  const runtimeEnvironmentId = args?.runtimeEnvironmentId?.trim()
  // A named PNG (a marked notes image) keeps its name wherever it is stored, so the file the agent
  // reads has the name its notes text gives it.
  const named =
    typeof args?.fileName === 'string' && /\.png$/i.test(args.fileName) ? args.fileName : undefined
  // A structured chat on a paired server keeps its pasted images in that server's store.
  if (runtimeEnvironmentId && args?.agentSessionAttachment) {
    return uploadPasteToAgentSessionAttachments(
      args.agentSessionAttachment,
      runtimeEnvironmentId,
      app.getPath('userData'),
      buffer,
      named
    )
  }
  // #17679: connectionId belongs to the owning runtime's SSH registry (Remote Server → SSH); only that runtime can save it.
  if (runtimeEnvironmentId) {
    return saveClipboardImageBufferInRuntime(
      app.getPath('userData'),
      runtimeEnvironmentId,
      buffer,
      args?.connectionId ?? null,
      named
    )
  }
  // Local structured-chat sends claim store-owned pastes; only unclaimed images are swept. Other composers keep the paste folder.
  if (args?.forNativeChatDraft === true && args.forStructuredChat === true && !args.connectionId) {
    const store = await options.localChatAttachmentStore?.().catch(() => null)
    if (store) {
      // Each stored file has its own folder, so a kept name never collides.
      return store.storeFile(named ?? agentSessionPastedImageName(Date.now(), randomUUID()), buffer)
    }
  }
  return saveClipboardImageBufferAsTempFile(buffer, args)
}

export function registerClipboardHandlers(
  /** Resolves a local path the core allows the window to read; throws when denied. */
  authorizeLocalPath: (path: string) => Promise<string>,
  handlerOptions: ClipboardHandlerOptions = {},
  ipc: IpcHandleRegistrar = ipcMain
): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('clipboard:readText')
    ipcMain.removeHandler('clipboard:readPasteContent')
    ipcMain.removeHandler('clipboard:readSelectionText')
    ipcMain.removeHandler('clipboard:writeText')
    ipcMain.removeHandler('clipboard:writeTerminalText')
    ipcMain.removeHandler('clipboard:writeSecretText')
    ipcMain.removeHandler('clipboard:writeSelectionText')
    ipcMain.removeHandler('clipboard:writeImage')
    ipcMain.removeHandler('clipboard:writeFile')
    ipcMain.removeHandler('clipboard:saveImageAsTempFile')
    ipcMain.removeHandler('clipboard:savePastedTextAsFile')
    ipcMain.removeHandler('clipboard:readImageThumbnail')
    ipcMain.removeHandler('clipboard:hasImage')
    ipcMain.removeHandler('clipboard:restoreNativeChatPastes')
    ipcMain.removeHandler('clipboard:copyImageToChatStore')

    void cleanupExpiredRemoteClipboardFiles()
    scheduleLegacyRemoteClipboardFileCleanup()
  }

  ipc.handle('clipboard:readText', async (event, options?: ReadClipboardTextOptions) => {
    assertTrustedClipboardTextSender(event)
    return assertClipboardTextWithinLimitWithYield(
      await readClipboardPlainText({
        ...clipboardFormatSnapshot(),
        readText: () => clipboard.readText()
      }),
      options
    )
  })
  ipc.handle(
    'clipboard:readPasteContent',
    async (event, options?: ReadClipboardPasteContentOptions): Promise<ClipboardPasteContent> => {
      assertTrustedClipboardTextSender(event)
      return readClipboardPasteContent(options, !isTrustedClipboardSender(event))
    }
  )
  ipc.handle('clipboard:readSelectionText', async (event, options?: ReadClipboardTextOptions) => {
    assertTrustedClipboardSender(event)
    return assertClipboardTextWithinLimitWithYield(
      process.platform === 'linux' ? await clipboard.selection.readText() : '',
      options
    )
  })
  ipc.handle('clipboard:restoreNativeChatPastes', (event, paths: unknown) => {
    assertTrustedClipboardSender(event)
    return restoreNativeChatPastes(paths)
  })
  // Preview in memory so the composer responds before the slower save completes.
  ipc.handle(
    'clipboard:readImageThumbnail',
    async (event): Promise<ClipboardImageThumbnail | null> => {
      assertTrustedClipboardSender(event)
      try {
        return buildClipboardImageThumbnail(
          await readClipboardNativeImage(clipboardFormatSnapshot())
        )
      } catch {
        // The save call reports rejected source data; the preview is best effort.
        return null
      }
    }
  )
  ipc.handle('clipboard:hasImage', async (event): Promise<boolean> => {
    assertTrustedClipboardSender(event)
    return (await readClipboardImageSource(clipboardFormatSnapshot())) !== null
  })
  // Give image-aware terminal tools a saved image path, or null when no image exists.
  ipc.handle(
    'clipboard:saveImageAsTempFile',
    async (event, args?: SaveClipboardImageAsTempFileArgs) => {
      assertTrustedClipboardSender(event)
      const { eventImageBytes: _eventImageBytes, png: _png, ...target } = args ?? {}
      return saveRequestedClipboardImage(args, (png) =>
        saveClipboardImageBufferForTarget(png, target, handlerOptions)
      )
    }
  )
  ipc.handle('clipboard:savePastedTextAsFile', (event, args: SavePastedTextAsFileArgs) => {
    assertTrustedClipboardSender(event)
    return savePastedTextAsFile(args, handlerOptions.localChatAttachmentStore)
  })
  ipc.handle('clipboard:copyImageToChatStore', async (event, filePath: unknown) => {
    assertTrustedClipboardSender(event)
    const { copyImageToChatStore } = await import('./chat-store-image-copy')
    return copyImageToChatStore(filePath, handlerOptions)
  })
  // Publish OS file references for Finder/Explorer paste.
  ipc.handle(
    'clipboard:writeFile',
    (event, args: unknown): ClipboardFileResult | Promise<ClipboardFileResult> => {
      assertTrustedClipboardSender(event)
      const request = normalizeClipboardWriteFileRequest(args)
      if (!request) {
        return { ok: false, reason: 'invalid-path' }
      }
      if (request.connectionId) {
        throw new SshHostNotServedError(request.connectionId)
      }
      const resolveFilePath: ClipboardFileDeps['resolveFilePath'] = async (path) => {
        try {
          const authorizedPath = await authorizeLocalPath(path)
          await stat(authorizedPath)
          return { ok: true, path: authorizedPath }
        } catch (error) {
          if (error instanceof Error && error.message === PATH_ACCESS_DENIED_MESSAGE) {
            return { ok: false, reason: 'access-denied' }
          }
          return { ok: false, reason: isENOENT(error) ? 'not-found' : 'invalid-path' }
        }
      }
      return publishClipboardOperation(request.filePath.length * 2, () =>
        writeFileToClipboard(request.filePath, {
          platform: process.platform,
          desktop: process.env.XDG_CURRENT_DESKTOP,
          resolveFilePath,
          writeBuffer: writeClipboardBuffer,
          runProcess
        })
      ).catch((error: unknown) => {
        if (error instanceof ClipboardPublisherBusyError) {
          return { ok: false, reason: 'clipboard-busy' }
        }
        throw error
      })
    }
  )
  ipc.handle('clipboard:writeText', async (event, text: string) => {
    assertTrustedClipboardTextSender(event)
    try {
      await publishClipboardText(text, 'ordinary')
    } catch (error) {
      // Native failures can name paths or platform state, so they stay here; the renderer
      // only renders a vetted reason (describeClipboardWriteFailure).
      console.error('[clipboard] writeText failed', error)
      throw error
    }
  })
  ipc.handle('clipboard:writeSecretText', async (event, text: string) => {
    assertTrustedClipboardTextSender(event)
    await publishClipboardText(text, 'ordinary')
    clearSecretFromClipboard(text)
    return { clearsLater: true }
  })
  ipc.handle('clipboard:writeTerminalText', async (event, text: string) => {
    assertTrustedClipboardTextSender(event)
    return publishClipboardText(text)
  })
  ipc.handle('clipboard:writeSelectionText', async (event, text: string) => {
    assertTrustedClipboardSender(event)
    const safeText = await assertClipboardTextWriteWithinLimitWithYield(text)
    if (process.platform === 'linux') {
      await clipboard.selection.writeText(safeText)
    }
  })
  ipc.handle('clipboard:writeImage', (event, dataUrl: string) => {
    assertTrustedClipboardSender(event)
    // Validate PNG data URIs in main too; renderer checks cannot constrain direct IPC.
    // Why: reject every refusal so callers never report a copy that left the clipboard unchanged.
    const prefix = 'data:image/png;base64,'
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix)) {
      throw new Error('Clipboard image must be a PNG data URL')
    }
    const contentBase64 = dataUrl.slice(prefix.length)
    assertClipboardImageBase64LengthWithinLimit(contentBase64.length)
    return publishClipboardOperation(contentBase64.length * 2, async () => {
      // createFromDataURL silently fails on large images in some macOS/Electron versions; decode base64 then use createFromBuffer.
      const buffer = Buffer.from(contentBase64, 'base64')
      assertClipboardImageByteLengthWithinLimit(buffer.byteLength)
      const image = nativeImage.createFromBuffer(buffer)
      if (image.isEmpty()) {
        throw new Error('Clipboard image could not be decoded')
      }
      assertClipboardImageDimensionsWithinLimit(image.getSize())
      await writeClipboardPng(clipboardImagePngBytes(buffer, image))
    })
  })
}

function normalizeClipboardWriteFileRequest(args: unknown): ClipboardWriteFileRequest | null {
  if (typeof args === 'string') {
    return { filePath: args }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return null
  }
  const filePath = (args as { filePath?: unknown }).filePath
  if (typeof filePath !== 'string') {
    return null
  }
  const connectionId = (args as { connectionId?: unknown }).connectionId
  if (typeof connectionId === 'string' && connectionId.trim() !== '') {
    return { filePath, connectionId }
  }
  return { filePath }
}
