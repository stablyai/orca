import type { ClipboardEvent, HTMLAttributes, ReactNode, Ref } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatTableProvider } from './markdown/NativeChatTable'
import { copyNativeChatSelection } from '../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import { NativeChatJumpToLatest } from './viewport/scroll/NativeChatJumpToLatest'
import {
  NativeChatDisclosureContext,
  useNativeChatDisclosures
} from './messages/disclosure/native-chat-disclosure-store'
import type { ReaderGesture } from './viewport/scroll/native-chat-autoscroll'
import { NativeChatForwardedGestureContext } from './viewport/scroll/native-chat-reader-scroll-input'
import {
  NativeChatTranscriptScrollContext,
  type NativeChatToolRunScroll
} from './viewport/scroll/native-chat-transcript-scroll-context'

function copyNativeChatTranscriptSelection(event: ClipboardEvent<HTMLDivElement>): void {
  const scroller = event.currentTarget.querySelector('[data-native-chat-scroll]')
  copyNativeChatSelection(event, scroller ?? event.currentTarget)
}

/** Every transcript's scroller: disclosures, forwarded visual gestures, selection copy, and Jump to latest. */
export function NativeChatTranscriptViewport({
  scrollRef,
  scrollerProps,
  toolRunScroll,
  forwardedGesture,
  showJump,
  onJump,
  besideJump,
  overlays,
  label,
  memoryKey,
  deferToolRunMount = false,
  children
}: {
  scrollRef: Ref<HTMLDivElement>
  scrollerProps: HTMLAttributes<HTMLDivElement>
  toolRunScroll: NativeChatToolRunScroll
  /** A reader gesture a row's visual frame took before the transcript could see it. */
  forwardedGesture: (gesture: ReaderGesture) => void
  showJump: boolean
  onJump: () => void
  besideJump?: ReactNode
  /** Drawn over the scroller, beside Jump to latest. */
  overlays?: ReactNode
  /** The scroller's accessible name; the conversation by default. */
  label?: string
  /** This transcript within its chat tab, for disclosures that outlive a released view. */
  memoryKey?: string
  /** A single room turn can keep thousands of collapsed tool runs on screen. */
  deferToolRunMount?: boolean
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const disclosures = useNativeChatDisclosures(memoryKey, deferToolRunMount)
  return (
    <NativeChatTableProvider resetKey={memoryKey}>
      <NativeChatDisclosureContext.Provider value={disclosures}>
        <NativeChatForwardedGestureContext.Provider value={forwardedGesture}>
          {/* Never shorter than the worker chip that sits on its end (0 without one). An inline-size
            container, so the scroller's 100cqi is its own outer width in every host. */}
          <div
            onCopy={copyNativeChatTranscriptSelection}
            data-transcript-controls=""
            className="relative min-h-[var(--native-chat-worker-chip-room,0px)] flex-1 [container-type:inline-size]"
          >
            <div
              ref={scrollRef}
              {...scrollerProps}
              // Measurement finds this named scroll root independently of utility classes.
              data-native-chat-scroll
              aria-label={label ?? t('components.native-chat.transcriptLabel', 'Conversation')}
              // Browser anchoring would add unattributed movement beside the follow policy's anchor.
              className="scrollbar-sleek scrollbar-sleek-contained relative h-full overflow-x-hidden overflow-y-auto [overflow-anchor:none] [scrollbar-gutter:stable_both-edges] focus-visible:outline-none"
            >
              <NativeChatTranscriptScrollContext.Provider value={toolRunScroll}>
                {children}
              </NativeChatTranscriptScrollContext.Provider>
            </div>
            {overlays}
            <NativeChatJumpToLatest visible={showJump} onJump={onJump} beside={besideJump} />
          </div>
        </NativeChatForwardedGestureContext.Provider>
      </NativeChatDisclosureContext.Provider>
    </NativeChatTableProvider>
  )
}
