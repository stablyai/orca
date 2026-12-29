import { useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
import { useNativeChatFindQuery } from '../../viewport/find/native-chat-find-query'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import { nativeChatUserMessageFolds } from '../../../../../../shared/native-chat/transcript/folding/native-chat-user-message-fold'
import {
  NATIVE_CHAT_UNKERNED_CSS,
  nativeChatTextHasUnkernedRun
} from '../../composer/editor/native-chat-unkerned-runs'

export function NativeChatUserMessageFold({
  messageId,
  markdown,
  onRefolded,
  className,
  children
}: {
  messageId: string
  markdown: string
  className?: string
  /** After the reader folded the prompt again, once its new height is laid out. */
  onRefolded?: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const { open, setOpen } = useNativeChatDisclosure(`user-message:${messageId}`, false)
  const finding = useNativeChatFindQuery().length > 0
  const longText = useMemo(() => nativeChatUserMessageFolds(markdown), [markdown])
  // A fold clips but still lays out the whole text, so it needs the composer's long-run rule.
  const unkerned = useMemo(() => nativeChatTextHasUnkernedRun(markdown), [markdown])
  // Measure each text revision; long-text heuristics can select a prompt that already fits the clip.
  const [measured, setMeasured] = useState({ markdown, fits: false })
  const fits = measured.markdown === markdown && measured.fits
  const folds = longText && !fits
  const folded = folds && !open
  const clipRef = useRef<HTMLDivElement | null>(null)
  const clipId = useId()
  const toggledRef = useRef(false)
  useLayoutEffect(() => {
    const clip = clipRef.current
    if (!clip || !finding || !folded) {
      return
    }
    const reveal = (): void => setOpen(true)
    clip.addEventListener('beforematch', reveal)
    return () => clip.removeEventListener('beforematch', reveal)
  }, [finding, folded, setOpen])
  useLayoutEffect(() => {
    const clip = clipRef.current
    if (folded && clip) {
      const fitsNow = clip.scrollHeight <= clip.clientHeight
      setMeasured((current) =>
        current.markdown === markdown && current.fits === fitsNow
          ? current
          : { markdown, fits: fitsNow }
      )
    }
    if (toggledRef.current) {
      toggledRef.current = false
      if (folded) {
        onRefolded?.()
      }
    }
  }, [folded, markdown, onRefolded])

  return (
    <>
      <div
        ref={clipRef}
        id={clipId}
        data-native-chat-user-message-folded={folded ? '' : undefined}
        className={cn(
          className,
          // A static clip is not the containing block, so an absolute .sr-only stretches the transcript.
          folded && 'relative',
          folded && 'max-h-44 overflow-hidden mask-b-from-[calc(100%-1.75rem)]'
        )}
        style={unkerned ? NATIVE_CHAT_UNKERNED_CSS : undefined}
        // Tabbing to a link under the fold scrolls the preview to it; the top returns once focus leaves.
        onBlur={(event) => {
          if (document.hasFocus() && !event.currentTarget.contains(event.relatedTarget)) {
            event.currentTarget.scrollTop = 0
          }
        }}
      >
        {children}
      </div>
      {folds ? (
        <div className="-mr-1.5 -mb-1 mt-1 flex select-none justify-end">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
            aria-expanded={open}
            aria-controls={clipId}
            onClick={() => {
              if (!open) {
                transcriptScroll?.readerLeavesEnd()
              }
              toggledRef.current = true
              setOpen(!open)
            }}
          >
            {open
              ? t('components.native-chat.userMessage.showLess', 'Show less')
              : t('components.native-chat.userMessage.showFull', 'Show full message')}
          </Button>
        </div>
      ) : null}
    </>
  )
}
