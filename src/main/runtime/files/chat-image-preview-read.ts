import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeFilePreviewResult } from '../../../shared/file-content/runtime-file-read'
import {
  NodeFileReadTooLargeError,
  readNodeFileHandleWithinLimit
} from '../../../shared/file-content/node-bounded-file-reader'
import { detectImageFileSignature } from '../../../shared/file-content/image-file-signature'
import {
  filePreviewExtension,
  filePreviewForPath
} from '../../../shared/file-preview/file-preview-kind'
import { MAX_PREVIEWABLE_BINARY_SIZE } from '../../filesystem/local-file-io/filesystem-file-content-inspection'
import { openLocalRegularFile } from '../../filesystem/local-file-io/local-regular-file-read'
import { resolveLocalFileRequestPath } from '../../ipc/filesystem/access/local-file-access-resolution'
import { tryReadOversizedPngThumbnailFromHandle } from '../../media/oversized-png-thumbnail-client'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { assertPreviewWithinTransportBudget } from './file-preview-budget'

const CHAT_IMAGE_ACCESS = { kind: 'chat-image' as const }

export function readLocalChatImagePreview(
  store: RuntimeStore,
  filePath: string,
  maxBytes: number,
  maxContentBytes?: number
): Promise<RuntimeFilePreviewResult> {
  // Automatic loads never wake a stopped WSL distro.
  return guardWslUncPathAccess(filePath, async () => {
    const imagePath = await resolveLocalFileRequestPath(filePath, CHAT_IMAGE_ACCESS, store)
    const preview = filePreviewForPath(imagePath)
    const extensionless = filePreviewExtension(imagePath) === ''
    if (preview?.kind !== 'image' && !extensionless) {
      throw new Error('not_an_image')
    }
    const fsImagePath = windowsFsPath(imagePath)
    const { handle, stats } = await openLocalRegularFile(fsImagePath)
    try {
      if (preview?.mimeType === 'image/png' || extensionless) {
        const thumbnail = await tryReadOversizedPngThumbnailFromHandle(
          handle,
          fsImagePath,
          stats,
          MAX_PREVIEWABLE_BINARY_SIZE
        )
        if (thumbnail) {
          return assertPreviewWithinTransportBudget(
            {
              content: thumbnail.toString('base64'),
              isBinary: true,
              isImage: true,
              mimeType: 'image/png'
            },
            maxContentBytes
          )
        }
      }
      let buffer: Buffer
      try {
        buffer = (await readNodeFileHandleWithinLimit(handle, maxBytes)).buffer
      } catch (error) {
        if (error instanceof NodeFileReadTooLargeError) {
          throw new Error('file_too_large')
        }
        throw error
      }
      const mimeType =
        preview?.kind === 'image' ? preview.mimeType : detectImageFileSignature(buffer)?.mimeType
      if (!mimeType) {
        throw new Error('not_an_image')
      }
      return assertPreviewWithinTransportBudget(
        { content: buffer.toString('base64'), isBinary: true, isImage: true, mimeType },
        maxContentBytes
      )
    } finally {
      await handle.close()
    }
  })
}
