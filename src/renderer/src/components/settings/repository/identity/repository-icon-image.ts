import {
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit,
  clipboardImageSizeWithinEdge
} from '../../../../../../shared/clipboard/clipboard-image'
import { readRasterImageDimensions } from '../../../../../../shared/file-preview/raster-image-dimensions'
import {
  MAX_REPO_ICON_UPLOAD_BYTES,
  type RepoIcon
} from '../../../../../../shared/repository/appearance/repo-icon'
import { blobToBase64, encodeImagePng } from '@/lib/clipboard/images/image-blob-png'

export const REPOSITORY_ICON_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const ICON_MAX_EDGE = 192

export async function repositoryIconFromImage(file: File): Promise<RepoIcon> {
  assertClipboardImageByteLengthWithinLimit(file.size)
  if (file.type && !REPOSITORY_ICON_IMAGE_TYPES.includes(file.type)) {
    throw new Error('Unsupported project image')
  }
  const dimensions = readRasterImageDimensions(new Uint8Array(await file.arrayBuffer()))
  if (!dimensions) {
    throw new Error('Invalid project image')
  }
  assertClipboardImageDimensionsWithinLimit(dimensions)

  // Keep the persisted PNG compatible with older paired clients. GIF/WebP animations use frame one.
  const bitmap = await createImageBitmap(file)
  try {
    const png = await encodeImagePng(bitmap, clipboardImageSizeWithinEdge(bitmap, ICON_MAX_EDGE))
    if (png.size > MAX_REPO_ICON_UPLOAD_BYTES) {
      throw new Error('Project image could not be saved')
    }
    return {
      type: 'image',
      source: 'upload',
      src: `data:image/png;base64,${await blobToBase64(png)}`,
      ...(file.name ? { label: file.name } : {})
    }
  } finally {
    bitmap.close()
  }
}
