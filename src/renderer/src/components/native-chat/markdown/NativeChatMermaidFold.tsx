import { useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { hashMarkdownContent } from '../../../../../shared/editor/markdown/mobile-markdown-document'
import { useNativeChatDisclosure } from '../messages/disclosure/native-chat-disclosure-store'
import { NativeChatTranscriptScrollContext } from '../viewport/scroll/native-chat-transcript-scroll-context'
import { NativeChatMarkdownCodeBlockContext } from './native-chat-markdown-code-block-context'

// Above the 400px the fold shows, so folding always hides more than the button under it adds.
const FOLDS_ABOVE_PX = 480

/** Shows the top of a tall diagram, so one drawing cannot push the conversation screens apart. */
export function NativeChatMermaidFold({
  source,
  children
}: {
  source: string
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const { rowKey } = useContext(NativeChatMarkdownCodeBlockContext)
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const { open, setOpen } = useNativeChatDisclosure(
    rowKey === undefined ? undefined : `mermaid-fold:${rowKey}:${hashMarkdownContent(source)}`,
    false
  )
  const clipRef = useRef<HTMLDivElement>(null)
  const drawingRef = useRef<HTMLDivElement>(null)
  const clipId = useId()
  const refoldedRef = useRef(false)
  const [tall, setTall] = useState(false)
  const folded = tall && !open
  useLayoutEffect(() => {
    const drawing = drawingRef.current
    if (!drawing) {
      return undefined
    }
    const measure = (): void => setTall(drawing.offsetHeight > FOLDS_ABOVE_PX)
    measure()
    // A wider or narrower pane rescales the drawing.
    return observeElementResize(drawing, measure)
  }, [])
  useLayoutEffect(() => {
    if (!folded || !refoldedRef.current) {
      return
    }
    refoldedRef.current = false
    const clip = clipRef.current
    const viewport = clip?.closest('[data-native-chat-scroll]')
    // Folding from a drawing's bottom can leave the reader past its new end.
    if (
      clip &&
      viewport &&
      clip.getBoundingClientRect().top < viewport.getBoundingClientRect().top
    ) {
      // A chat still held at its end would scroll straight back there.
      transcriptScroll?.readerLeavesEnd()
      clip.scrollIntoView({ block: 'start' })
    }
  }, [folded, transcriptScroll])

  return (
    <>
      <div
        ref={clipRef}
        id={clipId}
        className={cn(folded && 'max-h-100 overflow-hidden mask-b-from-[calc(100%-3rem)]')}
      >
        <div ref={drawingRef}>{children}</div>
      </div>
      {tall ? (
        <div
          // Chrome, not the message's words: Find counts what the message says.
          data-native-chat-find-skip
          className="mt-1 flex select-none justify-center"
        >
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-expanded={open}
            aria-controls={clipId}
            onClick={() => {
              refoldedRef.current = open
              if (!open) {
                // A chat held at its end would jump to the drawing's bottom.
                transcriptScroll?.readerLeavesEnd()
              }
              setOpen(!open)
            }}
          >
            {open
              ? t('components.native-chat.mermaid.showLess', 'Show less')
              : t('components.native-chat.mermaid.showFull', 'Show full diagram')}
          </Button>
        </div>
      ) : null}
    </>
  )
}
