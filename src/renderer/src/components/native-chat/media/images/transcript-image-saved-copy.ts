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

const fileKey = (block: ImageRef): string =>
  `${block.originalPath ?? block.path}\0${block.fallbackPath}`

/** A message's images, with the saved copy in place of each file that could not be read.
 *  `swapVersion` is absent while the workspace is unresolved: no read there may reach the file. */
export function useReadableTranscriptImages(
  blocks: readonly NativeChatBlock[],
  runtimeContext: RuntimeFileOperationArgs | null | undefined
): { images: ImageRef[]; swapVersion?: (block: ImageRef) => void } {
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
  const swapVersion = useCallback(
    (block: ImageRef) =>
      setUnreadable((current) => {
        const next = new Set(current)
        if (block.originalPath) {
          next.delete(fileKey(block))
        } else {
          next.add(fileKey(block))
        }
        return next
      }),
    []
  )
  return { images, swapVersion: runtimeContext === null ? undefined : swapVersion }
}

/** Reads the version not on screen, and swaps to it once readable: the saved copy after the file's
 *  own read failed, the file again while its copy is shown. True while that read is pending. */
export function useOtherImageVersion(
  block: ImageRef | undefined,
  runtimeContext: RuntimeFileOperationArgs | null | undefined,
  active: boolean,
  failed: boolean,
  swapVersion: ((block: ImageRef) => void) | undefined
): boolean {
  const other = !swapVersion
    ? undefined
    : block?.originalPath
      ? { ...block, path: block.originalPath, originalPath: undefined }
      : failed
        ? savedCopyOf(block)
        : undefined
  const read = useTranscriptImageSrc(other, runtimeContext, active)
  const readable = read.originalSrc !== undefined
  useEffect(() => {
    if (readable && block) {
      swapVersion?.(block)
    }
  }, [block, readable, swapVersion])
  return other !== undefined && !read.failed
}
