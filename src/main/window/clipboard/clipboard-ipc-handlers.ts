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
import { open as openUnpatched } from '../../filesystem/asar-transparent-fs'
import { PATH_ACCESS_DENIED_MESSAGE } from '../../filesystem/access/filesystem-auth'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { LOCAL_READ_OPEN_FLAGS } from '../../filesystem/local-file-io/local-regular-file-read'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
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
  resolveClipboardFilePath,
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
import { translateMain } from '../../i18n/main-i18n'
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

type ClipboardWriteFileRequest = {
  filePath: string
  connectionId?: string
  /** Chat's Copy File needs a readable regular local file, never Explorer's directory/SSH paths. */
  fileOnly?: boolean
  /** Runs the same resolution without publishing to the clipboard. */
  checkOnly?: boolean
}

export type LocalChatAttachmentFileStore = {
  storeFile(name: string, bytes: Buffer): Promise<string | null>
}

export type ClipboardHandlerOptions = {
  /** This machine's chat attachment store, after starting its chat host; null when it can't. */
  localChatAttachmentStore?: () => Promise<LocalChatAttachmentFileStore | null>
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
      named,
      translateMain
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
    const name = named ?? agentSessionPastedImageName(Date.now(), randomUUID())
    const stored = store ? await store.storeFile(name, buffer) : null
    if (stored !== null) {
      return stored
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
  // Publish OS file references for Finder/Explorer paste.
  ipc.handle(
    'clipboard:writeFile',
    (event, args: unknown): ClipboardFileResult | Promise<ClipboardFileResult> => {
      assertTrustedClipboardSender(event)
      return handleClipboardWriteFile(args, authorizeLocalPath)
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

function handleClipboardWriteFile(
  args: unknown,
  authorizeLocalPath: (path: string) => Promise<string>
): ClipboardFileResult | Promise<ClipboardFileResult> {
  const request = normalizeClipboardWriteFileRequest(args)
  if (!request) {
    return { ok: false, reason: 'invalid-path' }
  }
  if (request.connectionId) {
    throw new SshHostNotServedError(request.connectionId)
  }
  const resolveFilePath: ClipboardFileDeps['resolveFilePath'] = (path) =>
    resolveClipboardWritePath(path, request.fileOnly === true, authorizeLocalPath)
  if (request.checkOnly) {
    return resolveClipboardFilePath(request.filePath, clipboardFileDeps(resolveFilePath)).then(
      (resolved) => (resolved.ok ? { ok: true } : { ok: false, reason: resolved.reason })
    )
  }
  return publishClipboardOperation(request.filePath.length * 2, () =>
    writeFileToClipboard(request.filePath, clipboardFileDeps(resolveFilePath))
  ).catch((error: unknown) => {
    if (error instanceof ClipboardPublisherBusyError) {
      return { ok: false, reason: 'clipboard-busy' }
    }
    throw error
  })
}

async function resolveClipboardWritePath(
  filePath: string,
  fileOnly: boolean,
  authorizeLocalPath: (path: string) => Promise<string>
): Promise<{ ok: true; path: string } | { ok: false; reason: string }> {
  try {
    const authorizedPath = await authorizeLocalPath(filePath)
    if (fileOnly) {
      const handle = await openUnpatched(windowsFsPath(authorizedPath), LOCAL_READ_OPEN_FLAGS)
      try {
        const fileStats = await handle.stat()
        if (!fileStats.isFile()) {
          return { ok: false, reason: 'not-a-file' }
        }
      } finally {
        await handle.close()
      }
    } else {
      await stat(authorizedPath)
    }
    return { ok: true, path: authorizedPath }
  } catch (error) {
    if (error instanceof Error && error.message === PATH_ACCESS_DENIED_MESSAGE) {
      return { ok: false, reason: 'access-denied' }
    }
    if (isENOENT(error)) {
      return { ok: false, reason: 'not-found' }
    }
    const code =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof error.code === 'string'
        ? error.code
        : undefined
    if (code === 'EISDIR') {
      return { ok: false, reason: 'not-a-file' }
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return { ok: false, reason: 'not-readable' }
    }
    return { ok: false, reason: 'invalid-path' }
  }
}

function clipboardFileDeps(
  resolveFilePath: ClipboardFileDeps['resolveFilePath']
): ClipboardFileDeps {
  return {
    platform: process.platform,
    desktop: process.env.XDG_CURRENT_DESKTOP,
    resolveFilePath,
    writeBuffer: writeClipboardBuffer,
    runProcess
  }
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
  const fileOnly = 'fileOnly' in args ? args.fileOnly : undefined
  const checkOnly = 'checkOnly' in args ? args.checkOnly : undefined
  if (typeof connectionId === 'string' && connectionId.trim() !== '') {
    return {
      filePath,
      connectionId,
      ...(fileOnly === true ? { fileOnly: true } : {}),
      ...(checkOnly === true ? { checkOnly: true } : {})
    }
  }
  return {
    filePath,
    ...(fileOnly === true ? { fileOnly: true } : {}),
    ...(checkOnly === true ? { checkOnly: true } : {})
  }
}
