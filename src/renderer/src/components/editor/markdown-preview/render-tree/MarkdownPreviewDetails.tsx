import { createContext, use, type ComponentProps } from 'react'
import {
  markdownPreviewDetailsOpenCache,
  setWithLRU
} from '@/lib/editor/view-state/editor-view-state-cache'
import type { MarkdownPreviewPositionNode } from './markdown-preview-types'

// How: block keys also carry the preview's scroll cache key so two files keep separate state.
export const MarkdownPreviewDetailsContext = createContext<string | null>(null)

// Bounded like other view-state caches; toggling many hints cannot grow this for the renderer session.
const MARKDOWN_PREVIEW_DETAILS_MAX_ENTRIES = 512

type MarkdownPreviewDetailsProps = ComponentProps<'details'> & {
  node?: MarkdownPreviewPositionNode
}

export function MarkdownPreviewDetails({
  node,
  children,
  ...props
}: MarkdownPreviewDetailsProps) {
  const scrollCacheKey = use(MarkdownPreviewDetailsContext)
  const start = node?.position?.start
  const blockKey =
    scrollCacheKey !== null && start?.line !== undefined
      ? `${scrollCacheKey}:${start.line}:${start.column ?? 0}:${start.offset ?? 0}`
      : null
  const authoredOpen = props.open !== undefined && props.open !== false
  const open =
    blockKey !== null ? (markdownPreviewDetailsOpenCache.get(blockKey) ?? authoredOpen) : props.open
  return (
    <details
      {...props}
      open={open}
      onToggle={(event) => {
        if (blockKey !== null) {
          setWithLRU(
            markdownPreviewDetailsOpenCache,
            blockKey,
            event.currentTarget.open,
            MARKDOWN_PREVIEW_DETAILS_MAX_ENTRIES
          )
        }
        props.onToggle?.(event)
      }}
    >
      {children}
    </details>
  )
}
