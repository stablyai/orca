import {
  useRef,
  type ClipboardEvent,
  type HTMLAttributes,
  type ReactNode,
  type RefObject
} from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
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
import {
  NATIVE_CHAT_DOCK_SHIELD_ATTR,
  useNativeChatViewportInset
} from './viewport/scroll/use-native-chat-viewport-inset'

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
  overlays,
  label,
  memoryKey,
  extendBehindDock = false,
  isVisible = true,
  children
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  scrollerProps: HTMLAttributes<HTMLDivElement>
  toolRunScroll: NativeChatToolRunScroll
  /** A reader gesture a row's visual frame took before the transcript could see it. */
  forwardedGesture: (gesture: ReaderGesture) => void
  showJump: boolean
  onJump: () => void
  /** Drawn over the scroller, beside Jump to latest. */
  overlays?: ReactNode
  /** The scroller's accessible name; the conversation by default. */
  label?: string
  /** This transcript within its chat tab, for disclosures that outlive a released view. */
  memoryKey?: string
  /** Extend the inner scroll box downward behind the fitted dock so the scrollbar reaches the pane bottom. */
  extendBehindDock?: boolean
  isVisible?: boolean
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const disclosures = useNativeChatDisclosures(memoryKey)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  useNativeChatViewportInset({
    viewportRef,
    scrollRef,
    enabled: extendBehindDock,
    isVisible
  })
  return (
    <NativeChatDisclosureContext.Provider value={disclosures}>
      <NativeChatForwardedGestureContext.Provider value={forwardedGesture}>
        {/* Never shorter than the worker chip that sits on its end (0 without one). An inline-size
            container, so the scroller's 100cqi is its own outer width in every host. */}
        <div
          ref={viewportRef}
          data-native-chat-viewport={extendBehindDock ? '' : undefined}
          onCopy={copyNativeChatTranscriptSelection}
          className="relative min-h-[var(--native-chat-worker-chip-room,0px)] flex-1 [container-type:inline-size]"
        >
          <div
            ref={scrollRef}
            {...scrollerProps}
            // Measurement finds this named scroll root independently of utility classes.
            data-native-chat-scroll
            aria-label={label ?? t('components.native-chat.transcriptLabel', 'Conversation')}
            // Browser anchoring would add unattributed movement beside the follow policy's anchor.
            className={cn(
              'scrollbar-sleek scrollbar-sleek-contained overflow-x-hidden overflow-y-auto [overflow-anchor:none] [scrollbar-gutter:stable_both-edges] focus-visible:outline-none',
              extendBehindDock
                ? 'absolute inset-x-0 top-0 bottom-[calc(-1*var(--native-chat-viewport-bottom-inset,0px))] scroll-pb-[var(--native-chat-viewport-bottom-inset,0px)]'
                : 'relative h-full'
            )}
          >
            <NativeChatTranscriptScrollContext.Provider value={toolRunScroll}>
              {children}
            </NativeChatTranscriptScrollContext.Provider>
            {extendBehindDock ? (
              // Sticks under the dock over the masked end, inside the end padding (no extra scroll), above
              // raised transcript content (focused button groups use z-20); the masked scroller is its own
              // stacking context, so it never rises above the dock or overlays.
              <div
                aria-hidden
                {...{ [NATIVE_CHAT_DOCK_SHIELD_ATTR]: '' }}
                className="pointer-events-auto sticky bottom-0 z-50 -mt-[var(--native-chat-viewport-bottom-inset,0px)] h-[var(--native-chat-viewport-bottom-inset,0px)]"
              />
            ) : null}
          </div>
          {overlays}
          <NativeChatJumpToLatest visible={showJump} onJump={onJump} />
        </div>
      </NativeChatForwardedGestureContext.Provider>
    </NativeChatDisclosureContext.Provider>
  )
}
