import { useContext, useEffect, useEffectEvent, useMemo } from 'react'
import {
  loadLocalImageSrc,
  useLocalImageSrcResult
} from '@/components/editor/document-images/useLocalImageSrc'
import {
  getLocalImageSrcCacheKey,
  localImagePathToSrc
} from '@/components/editor/document-images/local-image-src-path'
import { getCachedLocalImageBytes } from '@/components/editor/document-images/local-image-src-cache'
import { cn } from '@/lib/class-names'
import { chatImageAccess } from '@/lib/files/access/local-file-access'
import {
  filePreviewForPath,
  isChatImagePreview
} from '../../../../../../shared/file-preview/file-preview-kind'
import { formatFileSize } from '../../../../../../shared/text/format-bytes'
import { resolveNativeChatFileLink } from '../actions/native-chat-file-link'
import {
  NativeChatMarkdownImageOwnerContext,
  nativeChatTranscriptFileLinkContext,
  nativeChatTranscriptFilesContext
} from '../../media/images/native-chat-markdown-image-owner'
import type { NativeChatImageRuntimeContext } from '../../media/images/native-chat-image-runtime-context'

const IMAGE_ACCESS = chatImageAccess()

export type NativeChatImageLinkFile = {
  path: string
  runtimeContext: NonNullable<NativeChatImageRuntimeContext>
}

/** The image file a chat link points at, on the host an inline image would be read from. */
export function useNativeChatImageLinkFile(
  href: string | undefined
): NativeChatImageLinkFile | null {
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  return useMemo(() => {
    const runtimeContext = nativeChatTranscriptFilesContext(owner)
    const path = resolveNativeChatFileLink(
      href,
      nativeChatTranscriptFileLinkContext(owner)
    )?.absolutePath
    return runtimeContext && path && isChatImagePreview(filePreviewForPath(path))
      ? { path, runtimeContext }
      : null
  }, [href, owner])
}

/** Reads the file into the shared image cache, as the card's own loader would. */
export function loadNativeChatImageLinkFile({
  path,
  runtimeContext
}: NativeChatImageLinkFile): Promise<string | null> {
  return loadLocalImageSrc(
    localImagePathToSrc(path),
    path,
    runtimeContext.connectionId,
    runtimeContext,
    IMAGE_ACCESS
  )
}

/** An SVG without its own size still reports a stand-in natural size; only a bitmap of it refuses. */
function hasIntrinsicSize(image: HTMLImageElement): Promise<boolean> {
  return createImageBitmap(image).then(
    (bitmap) => {
      bitmap.close()
      return true
    },
    () => false
  )
}

export type NativeChatImagePeekPicture = {
  src: string
  width: number
  height: number
  bytes: number | undefined
}

/** Mounted while a card is wanted. A file that can't be read or drawn, at first or on a later reread, has no card. */
export function NativeChatImagePeekLoader({
  file,
  onLoad,
  onUnavailable
}: {
  file: NativeChatImageLinkFile
  onLoad: (picture: NativeChatImagePeekPicture) => void
  onUnavailable: () => void
}): null {
  const rawSrc = localImagePathToSrc(file.path)
  const { src, status } = useLocalImageSrcResult(
    rawSrc,
    file.path,
    file.runtimeContext.connectionId,
    file.runtimeContext,
    IMAGE_ACCESS
  )
  const reportUnavailable = useEffectEvent(onUnavailable)
  useEffect(() => {
    if (status === 'failed') {
      reportUnavailable()
    }
  }, [status])
  useEffect(() => {
    if (!src) {
      return
    }
    const key = getLocalImageSrcCacheKey(
      rawSrc,
      file.path,
      file.runtimeContext.connectionId,
      file.runtimeContext,
      IMAGE_ACCESS
    )
    let cancelled = false
    const image = new Image()
    image.onload = async () => {
      const sized = !/\.svg$/i.test(file.path) || (await hasIntrinsicSize(image))
      if (!cancelled) {
        onLoad({
          src,
          width: sized ? image.naturalWidth : 0,
          height: sized ? image.naturalHeight : 0,
          bytes: key ? getCachedLocalImageBytes(key) : undefined
        })
      }
    }
    image.onerror = () => {
      if (!cancelled) {
        reportUnavailable()
      }
    }
    image.src = src
    return () => {
      cancelled = true
    }
  }, [src, rawSrc, file, onLoad])
  return null
}

/** The picture over one line: file size, then pixel size where the card has room for both. */
export function NativeChatImagePeekFigure({
  picture: { src, width, height, bytes }
}: {
  picture: NativeChatImagePeekPicture
}): React.JSX.Element {
  const size = bytes === undefined ? null : formatFileSize(bytes)
  const pixels = width > 0 && height > 0 ? `${width} × ${height}` : null
  return (
    <>
      {/* An image with no size of its own would shrink to the caption's width. */}
      <img
        src={src}
        alt=""
        className={cn('mx-auto block max-h-72 max-w-full object-contain', !pixels && 'w-64')}
      />
      {/* One line high: pixel size that does not fit wraps out of sight. */}
      <p className="mt-1 flex h-4 flex-wrap justify-center gap-x-1 overflow-hidden text-2xs leading-4 whitespace-nowrap text-muted-foreground tabular-nums">
        {size ? <span>{size}</span> : null}
        {pixels ? <span>{size ? `· ${pixels}` : pixels}</span> : null}
      </p>
    </>
  )
}
