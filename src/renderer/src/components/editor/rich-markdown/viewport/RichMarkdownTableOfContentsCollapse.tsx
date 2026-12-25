import type { ReactNode, RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import { HorizontalCollapse } from '@/components/ui/collapse'
import { useRichMarkdownWidthToggle } from './use-rich-markdown-width-toggle'

export function RichMarkdownTableOfContentsCollapse({
  open,
  editor,
  scrollContainerRef,
  children
}: {
  open: boolean
  editor: Editor | null
  scrollContainerRef: RefObject<HTMLElement | null>
  children: ReactNode
}): React.JSX.Element {
  const collapseOpen = useRichMarkdownWidthToggle(open, editor, scrollContainerRef)

  return (
    <HorizontalCollapse open={collapseOpen} className="min-h-0" innerClassName="flex min-h-0">
      {children}
    </HorizontalCollapse>
  )
}
