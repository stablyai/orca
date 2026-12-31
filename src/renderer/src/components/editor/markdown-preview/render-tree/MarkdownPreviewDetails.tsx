import { useContext, useEffectEvent, useLayoutEffect, useRef, type ComponentProps } from 'react'
import type { ExtraProps } from 'react-markdown'
import {
  markdownPreviewDetailsOpenCache,
  setWithLRU
} from '@/lib/editor/view-state/editor-view-state-cache'
import { MarkdownPreviewImageContext } from './MarkdownPreviewImage'

const MAX_TOGGLED_DETAILS = 512

export function MarkdownPreviewDetails({ node, ...props }: ComponentProps<'details'> & ExtraProps) {
  const { scrollCacheKey } = useContext(MarkdownPreviewImageContext)
  const sourceOffset = node?.position?.start.offset
  const blockKey =
    scrollCacheKey && sourceOffset !== undefined ? `${scrollCacheKey}\0${sourceOffset}` : undefined
  const element = useRef<HTMLDetailsElement>(null)

  const restoreOpen = useEffectEvent((details: HTMLDetailsElement) => {
    const saved = blockKey ? markdownPreviewDetailsOpenCache.get(blockKey) : undefined
    if (saved !== undefined) {
      details.open = saved
    }
  })
  const saveOpen = useEffectEvent((details: HTMLDetailsElement) => {
    if (!blockKey) {
      return
    }
    if (details.open === Boolean(props.open)) {
      markdownPreviewDetailsOpenCache.delete(blockKey)
    } else {
      setWithLRU(markdownPreviewDetailsOpenCache, blockKey, details.open, MAX_TOGGLED_DETAILS)
    }
  })
  // Edits move blocks while the preview is open, so only the offset at unmount matches the next mount.
  useLayoutEffect(() => {
    const details = element.current
    if (!details) {
      return
    }
    restoreOpen(details)
    return () => saveOpen(details)
  }, [])

  return <details {...props} ref={element} />
}
