import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { formatPluginChatDraftText } from '../../../../../shared/plugins/workers/plugin-host-api-chat-draft'
import { CLIPBOARD_IMAGE_MAX_PIXELS } from '../../../../../shared/clipboard/clipboard-image'
import { readRasterImageDimensions } from '../../../../../shared/file-preview/raster-image-dimensions'
import { useAppStore } from '@/store'
import { lookupCustomEditorSessionFile } from '@/store/plugins/file-editors/plugin-custom-editor-session-registry'
import {
  nativeChatNotesDestinationStatus,
  nativeChatNotesPrimaryDestination,
  nativeChatNotesStillInDraft,
  takeOutNativeChatNotesHandOff
} from '@/components/native-chat/media/notes/native-chat-notes-handoff'
import {
  recordOwnChip,
  restoreWipedWhitespace,
  type NativeChatNotesOwnWrites
} from '@/components/native-chat/media/notes/native-chat-notes-rollback'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { removeImageWithReferences } from '@/components/native-chat/composer/editor/native-chat-composer-image-references'
import { openAddToChatMenuAt } from '@/components/native-chat/selection-quotes/add-to-chat-point-menu'
import { resolveWorkspace } from './plugin-view-host-actions'

const fail = (requestId: string, code: string, message: string): PluginViewReply => ({
  requestId,
  ok: false,
  code,
  message
})

function findLiveComposerDestination(
  worktreeId: string
): ReturnType<typeof nativeChatNotesPrimaryDestination> {
  if (typeof document === 'undefined') {
    return null
  }
  const roots = Array.from(document.querySelectorAll<HTMLElement>('[data-native-chat-root]'))
  for (const root of roots) {
    if (
      root.dataset.nativeChatWorktreeId !== worktreeId ||
      root.hasAttribute('data-bot-group') ||
      root.closest('[hidden], [inert]')
    ) {
      continue
    }
    const candidate = nativeChatNotesPrimaryDestination(root)
    if (candidate && nativeChatNotesDestinationStatus(candidate).ok) {
      return candidate
    }
  }
  return null
}

function pickerAnchor(): { x: number; y: number } {
  if (typeof window === 'undefined') {
    return { x: 240, y: 240 }
  }
  return {
    x: Math.max(80, Math.round(window.innerWidth * 0.5)),
    y: Math.max(80, Math.round(window.innerHeight * 0.35))
  }
}

function normalizedPngFileName(name: string): string {
  return /\.png$/i.test(name)
    ? name
    : `${name.replace(/\.(?:jpe?g|webp|gif)$/i, '') || 'image'}.png`
}

async function prepareDraftAttachmentBlob(item: {
  name: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  bytes: Uint8Array
}): Promise<{ blob: Blob; fileName: string }> {
  const fileName = normalizedPngFileName(item.name)
  const buffer = new Uint8Array(item.bytes).buffer
  const source = new Blob([buffer], { type: item.mimeType })
  if (item.mimeType === 'image/png' || item.mimeType === 'image/jpeg') {
    return { blob: source, fileName }
  }
  const headerSize = readRasterImageDimensions(item.bytes)
  if (
    headerSize &&
    (headerSize.width <= 0 ||
      headerSize.height <= 0 ||
      headerSize.width * headerSize.height > CLIPBOARD_IMAGE_MAX_PIXELS)
  ) {
    throw new Error(`Image "${item.name}" exceeds the supported pixel limit.`)
  }
  // Electron's `nativeImage.createFromBuffer` decodes PNG/JPEG only; rasterize WebP/GIF via Chromium.
  const bitmap = await createImageBitmap(source)
  try {
    if (
      bitmap.width <= 0 ||
      bitmap.height <= 0 ||
      bitmap.width * bitmap.height > CLIPBOARD_IMAGE_MAX_PIXELS
    ) {
      throw new Error(`Image "${item.name}" exceeds the supported pixel limit.`)
    }
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error(`Could not prepare "${item.name}" for the chat draft.`)
    }
    context.drawImage(bitmap, 0, 0)
    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!pngBlob) {
      throw new Error(`Could not convert "${item.name}" to PNG for the chat draft.`)
    }
    return { blob: pngBlob, fileName }
  } finally {
    bitmap.close()
  }
}

/** Handles `chat.insertDraft` inside the calling window: appends to a visible composer or opens the picker. */
export async function insertPluginChatDraft(
  request: Extract<PluginViewRequest, { kind: 'insert-chat-draft' }>
): Promise<PluginViewReply> {
  const state = useAppStore.getState()
  const editorFileId =
    request.surface === 'editor' ? lookupCustomEditorSessionFile(request.sessionToken) : null
  const editorFile = editorFileId
    ? (state.openFiles.find((file) => file.id === editorFileId) ?? null)
    : null
  let requestedWorktreeId: string | null = null
  if (request.workspaceId !== undefined) {
    requestedWorktreeId = resolveWorkspace(request.workspaceId)?.id ?? null
    if (!requestedWorktreeId) {
      return fail(
        request.requestId,
        'no_workspace',
        `This window does not list ${request.workspaceId}.`
      )
    }
    if (editorFile?.worktreeId && requestedWorktreeId !== editorFile.worktreeId) {
      return fail(
        request.requestId,
        'invalid_params',
        'workspaceId does not match the custom editor file workspace.'
      )
    }
  }
  const worktreeId = editorFile?.worktreeId ?? requestedWorktreeId ?? state.activeWorktreeId
  if (!worktreeId) {
    return fail(request.requestId, 'no_workspace', 'No workspace is open to receive this draft.')
  }
  const formattedText = formatPluginChatDraftText({
    text: request.text,
    quotes: request.quotes,
    sourceRelativePath: editorFile?.relativePath ?? null
  })
  const attachments = request.attachments ?? []
  if (!formattedText && attachments.length === 0) {
    return fail(
      request.requestId,
      'invalid_params',
      'Nothing to insert after sanitizing text and quotes.'
    )
  }
  const destination = request.target === 'active' ? findLiveComposerDestination(worktreeId) : null
  if (!destination) {
    if (!formattedText) {
      return fail(
        request.requestId,
        'no_composer',
        'Open a native chat to attach images without text.'
      )
    }
    const { x, y } = pickerAnchor()
    openAddToChatMenuAt({
      worktreeId,
      quote: formattedText,
      launchSource: 'notes_send',
      x,
      y
    })
    return {
      requestId: request.requestId,
      ok: true,
      draft: { delivered: true, mode: 'picker', attachmentsAttached: 0 }
    }
  }
  const before = readNativeChatComposerDraft(destination.scopeKey)
  const ids: string[] = []
  const own: NativeChatNotesOwnWrites = { chips: [] }
  let added: { ids: string[]; text: string } | null = null
  try {
    for (const item of attachments) {
      const status = nativeChatNotesDestinationStatus(destination)
      if (!status.ok) {
        throw new Error('The active chat composer is no longer available.')
      }
      const attach = status.handle.attachGeneratedImage
      if (!attach) {
        throw new Error('The active chat composer cannot accept image attachments.')
      }
      const pre = readNativeChatComposerDraft(destination.scopeKey)
      const prepared = await prepareDraftAttachmentBlob(item)
      let id: string | null
      try {
        id = await attach(prepared.blob, {
          directEventImage: true,
          fileName: prepared.fileName
        })
      } catch (error) {
        restoreWipedWhitespace(destination.scopeKey, pre)
        throw error
      }
      if (!id || !nativeChatNotesStillInDraft(destination.scopeKey, [id])) {
        restoreWipedWhitespace(destination.scopeKey, pre)
        const shown = destination.element.dataset.nativeChatComposerScope
        if (
          id &&
          shown &&
          shown !== destination.scopeKey &&
          nativeChatNotesStillInDraft(shown, [id])
        ) {
          removeImageWithReferences(shown, null, id)
        }
        throw new Error(`Could not attach "${item.name}" to the chat draft.`)
      }
      ids.push(id)
      own.chips.push(recordOwnChip(pre, readNativeChatComposerDraft(destination.scopeKey), id))
    }
    if (formattedText) {
      own.beforeNotes = readNativeChatComposerDraft(destination.scopeKey)
      const durable = appendToNativeChatComposerDraft(
        destination.scopeKey,
        { text: formattedText },
        undefined,
        undefined,
        true
      )
      added = { ids, text: formattedText }
      own.afterNotes = readNativeChatComposerDraft(destination.scopeKey).text
      if (!durable) {
        throw new Error('Could not save the quoted text into the chat draft.')
      }
    }
    return {
      requestId: request.requestId,
      ok: true,
      draft: { delivered: true, mode: 'draft', attachmentsAttached: ids.length }
    }
  } catch (error) {
    takeOutNativeChatNotesHandOff(
      destination.scopeKey,
      added ?? { ids, text: '' },
      before.text,
      own
    )
    return fail(
      request.requestId,
      'action_failed',
      error instanceof Error ? error.message : 'Could not insert draft into chat.'
    )
  }
}
