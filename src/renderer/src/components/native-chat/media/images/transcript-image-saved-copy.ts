import { useCallback, useEffect, useMemo, useState } from 'react'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { getRuntimePathBasename } from '../../../../../../shared/file-access/cross-platform-path'
import type { RuntimeFileOperationArgs } from '../../../../runtime/files/runtime-file-client-types'
import { useTranscriptImageSrc, type ImageRef } from './transcript-image-source'

function savedCopyOf(block: ImageRef | undefined): ImageRef | undefined {
  return block?.path && block.fallbackPath && block.fallbackPath !== block.path
    ? {
        ...block,
        path: block.fallbackPath,
        originalPath: block.path,
        alt: block.alt ?? getRuntimePathBasename(block.path)
      }
    : undefined
}

const fileKey = (block: ImageRef): string => `${block.path}\0${block.fallbackPath}`

/** A message's images, with the saved copy in place of each file that could not be read. */
export function useReadableTranscriptImages(
  blocks: readonly NativeChatBlock[],
  runtimeContext: RuntimeFileOperationArgs | null | undefined
): { images: ImageRef[]; showSavedCopy: (block: ImageRef) => void } {
  const [unreadable, setUnreadable] = useState<ReadonlySet<string>>(() => new Set())
  const images = useMemo(
    () =>
      blocks
        .filter((block) => block.type === 'image-ref')
        .map((block: ImageRef) =>
          runtimeContext === null || unreadable.has(fileKey(block))
            ? (savedCopyOf(block) ?? block)
            : block
        ),
    [blocks, runtimeContext, unreadable]
  )
  const showSavedCopy = useCallback(
    (block: ImageRef) => setUnreadable((current) => new Set(current).add(fileKey(block))),
    []
  )
  return { images, showSavedCopy }
}

/** Reads the saved copy once the file's own read failed, and reports it when it is readable.
 *  True while that read is pending. */
export function useSavedImageCopy(
  block: ImageRef | undefined,
  runtimeContext: RuntimeFileOperationArgs | null | undefined,
  fileFailed: boolean,
  showSavedCopy: ((block: ImageRef) => void) | undefined
): boolean {
  const copy = fileFailed && showSavedCopy ? savedCopyOf(block) : undefined
  const read = useTranscriptImageSrc(copy, runtimeContext, copy !== undefined)
  const readable = read.originalSrc !== undefined
  useEffect(() => {
    if (readable && block) {
      showSavedCopy?.(block)
    }
  }, [block, readable, showSavedCopy])
  return copy !== undefined && !read.failed
}
