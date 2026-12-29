import type { Editor } from '@tiptap/react'
import { toast } from 'sonner'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { useAppStore } from '@/store/index'
import { requireRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { insertRichMarkdownImageFromPath } from './rich-markdown-image-insert'
import { captureRichMarkdownImageInsertionTarget } from './rich-markdown-image-insertion-target'
import { showRichMarkdownImageInsertionCanceled } from './rich-markdown-image-insertion-feedback'
import { translate } from '@/i18n/i18n'
import { clipboardEventHasRealText } from '@/lib/clipboard/clipboard-real-text'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { convertImageBlobToPng } from '@/lib/clipboard/images/image-blob-png'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { agentSessionPastedImageName } from '#shared/agent-session/agent-session-attachments'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'

export type RichMarkdownImagePasteArgs = {
  editor: Editor | null
  event: ClipboardEvent
  filePath: string
  worktreeId: string | null
  runtimeEnvironmentId?: string | null
}

export function clipboardHasImage(event: ClipboardEvent): boolean {
  const data = event.clipboardData
  if (!data) {
    return false
  }
  return Array.from(data.items).some(isImageItem)
}

function isImageItem(item: DataTransferItem): boolean {
  return item.kind === 'file' && item.type.startsWith('image/')
}

export function handleRichMarkdownImagePaste({
  editor,
  event,
  filePath,
  worktreeId,
  runtimeEnvironmentId
}: RichMarkdownImagePasteArgs): boolean {
  // Spreadsheets put a picture of the copied cells beside them.
  if (!editor || !clipboardHasImage(event) || clipboardEventHasRealText(event)) {
    return false
  }

  event.preventDefault()
  const target = captureRichMarkdownImageInsertionTarget(editor)
  if (!target) {
    return true
  }

  // The event's items are gone after this turn, so the picture is taken from it now.
  const image = Array.from(event.clipboardData?.items ?? [])
    .find(isImageItem)
    ?.getAsFile()
  const saved =
    image && isWebClientLocation()
      ? holdPastedImage(image)
      : saveClipboardImageForMarkdownPaste(worktreeId, runtimeEnvironmentId)
  void saved
    .then((sourcePath) => {
      if (!sourcePath) {
        return
      }
      if (!target.getRange()) {
        showRichMarkdownImageInsertionCanceled()
        return
      }
      return insertRichMarkdownImageFromPath({
        editor,
        filePath,
        sourcePath,
        worktreeId,
        runtimeEnvironmentId,
        getInsertionRange: target.getRange
      })
    })
    .catch((err) => {
      toast.error(
        stripIpcInvokeWrapper(
          err,
          translate(
            'auto.components.editor.useLocalImagePick.175cb8b8ce',
            'Failed to insert image.'
          )
        )
      )
    })
    .finally(target.dispose)

  return true
}

/** A browser tab has no temp folder; the note's own import uploads the held picture. */
async function holdPastedImage(image: File): Promise<string> {
  const png = await convertImageBlobToPng(image, { downscaleToFit: true })
  const name = agentSessionPastedImageName(Date.now(), createNonSecureContextUuid())
  return holdBrowserAttachmentFiles([new File([png], name, { type: 'image/png' })])[0]
}

async function saveClipboardImageForMarkdownPaste(
  worktreeId: string | null,
  runtimeEnvironmentId?: string | null
): Promise<string | null> {
  const hasRuntimeOwner =
    requireRuntimeTargetForFileOwner(useAppStore.getState(), worktreeId, runtimeEnvironmentId)
      .kind === 'environment'
  // Runtime clipboard imports belong on the runtime host; SSH temp saves would place them on the wrong machine.
  const connectionId = hasRuntimeOwner ? undefined : (getConnectionId(worktreeId) ?? undefined)

  return window.api.ui.saveClipboardImageAsTempFile({ connectionId })
}
