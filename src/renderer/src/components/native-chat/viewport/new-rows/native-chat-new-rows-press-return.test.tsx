// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { Window } from 'happy-dom'
import { useContext, useRef, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { buildNativeChatTranscriptSlots } from '../../conversation/slots/native-chat-transcript-slots'
import { NativeChatVisualFrame } from '../../media/visuals/NativeChatVisualFrame'
import { NativeChatTranscriptViewport } from '../../NativeChatTranscriptViewport'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../pane/ownership/native-chat-view-memory'
import {
  NativeChatForwardedGestureContext,
  useNativeChatReaderScrollInput
} from '../scroll/native-chat-reader-scroll-input'
import { NativeChatNewRowsMarker } from './NativeChatNewRowsMarker'
import { useNativeChatNewRowsMarker } from './native-chat-new-rows-marker'
import { useNativeChatReaderActs } from './use-native-chat-reader-acts'

// Why: the window takes the click that brings it back, so a reader who returns by pressing in a visual
// (to select its text) must keep their place: the reveal would move the content under the pointer.

const focus = vi.hoisted(() => ({ windowFocused: true }))
vi.mock('@/attention/use-orca-window-foreground-focused', () => ({
  useOrcaWindowForegroundFocused: (shown: boolean) => shown && focus.windowFocused
}))

const TAB = { tabId: 'tab-press', worktreeId: 'wt-press' }
const NO_TURNS: ReadonlySet<string> = new Set()
const TOOL_RUN = {
  canAdjustToolRunScroll: () => false,
  adjustToolRunScroll: () => {},
  readerLeavesEnd: () => {}
}
const VISUAL = {
  revision: 'r1',
  html: '<body><p>Chart</p></body>',
  path: '/tmp/chart.html',
  hasLocalImages: false,
  staticLinks: new Set<string>()
}
const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent')

function slotsWith(replies: number) {
  const messages = ['ask', ...Array.from({ length: replies }, (_, index) => `reply-${index}`)].map(
    (id, index): NativeChatMessage => ({
      id,
      role: index === 0 ? 'user' : 'assistant',
      source: 'transcript',
      timestamp: index,
      journalPosition: { sequence: index + 1, index: 0 },
      blocks: [{ type: 'text', text: `Row ${id}.` }]
    })
  )
  return buildNativeChatTranscriptSlots({
    messages,
    turnKeys: messages.map(() => 'ask'),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: NO_TURNS,
    isWorking: false,
    lifecycleWorking: false
  })
}

/** The visual as the transcript mounts it: its frame forwards what it takes to the transcript. */
function Visual(): React.JSX.Element {
  const forward = useContext(NativeChatForwardedGestureContext)
  const scope = useRef<HTMLDivElement>(null)
  return (
    <div ref={scope}>
      <NativeChatVisualFrame
        document={VISUAL}
        title="Chart"
        themeScope={scope}
        onRetired={() => {}}
        onReaderGesture={forward ?? undefined}
      />
    </div>
  )
}

function Conversation({
  slots,
  onReveal
}: {
  slots: ReturnType<typeof slotsWith>
  onReveal: (element: HTMLElement) => void
}): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const newRows = useNativeChatNewRowsMarker(slots, [], NO_TURNS, true, 'press-return')
  const acts = useNativeChatReaderActs(() => {}, newRows.readerActed)
  const reader = useNativeChatReaderScrollInput(scrollRef, {
    onReaderScroll: () => {},
    onLeaveEnd: () => {},
    onScrollGesture: () => {},
    onReaderAct: acts.onReaderAct
  })
  return (
    <NativeChatTranscriptViewport
      scrollRef={scrollRef}
      scrollerProps={{ onFocus: acts.onTranscriptFocus, ...reader.scrollerProps }}
      toolRunScroll={TOOL_RUN}
      forwardedGesture={reader.forwardedGesture}
      showJump={false}
      onJump={() => {}}
    >
      <div data-index="0">
        {newRows.marker ? (
          <NativeChatNewRowsMarker
            marker={newRows.marker}
            readerAtEnd={() => true}
            onReveal={onReveal}
          />
        ) : null}
        <Visual />
      </div>
    </NativeChatTranscriptViewport>
  )
}

const inTab = ({ children }: { children: ReactNode }) => (
  <TooltipProvider>
    <NativeChatViewTabContext value={TAB}>{children}</NativeChatViewTabContext>
  </TooltipProvider>
)

const nextFrame = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))

/** Follows the conversation, looks away while a reply lands, and comes back. */
function returnAfterReply() {
  const onReveal = vi.fn()
  const view = render(<Conversation slots={slotsWith(1)} onReveal={onReveal} />, {
    wrapper: inTab
  })
  focus.windowFocused = false
  view.rerender(<Conversation slots={slotsWith(1)} onReveal={onReveal} />)
  view.rerender(<Conversation slots={slotsWith(2)} onReveal={onReveal} />)
  focus.windowFocused = true
  view.rerender(<Conversation slots={slotsWith(2)} onReveal={onReveal} />)
  const frame = view.container.querySelector('iframe')
  if (!frame) {
    throw new Error('visual frame missing')
  }
  return { onReveal, frame }
}

/** Runs the frame's own shell and presses inside it; what the shell posts reaches the host as from the frame. */
function pressInside(frame: HTMLIFrameElement, trusted: boolean): void {
  const page = frame.getAttribute('srcdoc') ?? ''
  const script = page.slice(page.indexOf('<script>') + '<script>'.length, page.indexOf('</script>'))
  const shell = new Window()
  const posts: unknown[] = []
  Object.defineProperty(shell, 'parent', {
    value: { postMessage: (message: unknown) => posts.push(message) }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom windows evaluate scripts in their own realm.
  ;(shell as unknown as { eval: (code: string) => void }).eval(script)
  const press = new shell.PointerEvent('pointerdown', { bubbles: true })
  Object.defineProperty(press, 'isTrusted', { value: trusted })
  shell.document.body.dispatchEvent(press)
  shell.close()
  act(() => {
    for (const data of posts) {
      window.dispatchEvent(new MessageEvent('message', { data, source: frame.contentWindow }))
    }
  })
}

beforeEach(() => {
  focus.windowFocused = true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the marker reads only this setting.
  useAppStore.setState({ settings: { nativeChatMarkNewMessages: true } as never })
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
    unifiedTabsByWorktree: { [TAB.worktreeId]: [{ id: TAB.tabId } as Tab] }
  })
  // happy-dom lays nothing out; the reveal measures the marker within its row and the scroller.
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement
    }
  })
})
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
  if (offsetParent) {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', offsetParent)
  }
})

it('brings a reader who comes back without pressing to the new rows', async () => {
  const { onReveal } = returnAfterReply()
  await nextFrame()
  expect(onReveal).toHaveBeenCalledOnce()
})

it('keeps the place of a reader who comes back by pressing inside a visual', async () => {
  const { onReveal, frame } = returnAfterReply()
  pressInside(frame, true)
  await nextFrame()
  expect(onReveal).not.toHaveBeenCalled()
})

it('reveals when the visual saw only an untrusted press', async () => {
  const { onReveal, frame } = returnAfterReply()
  pressInside(frame, false)
  await nextFrame()
  expect(onReveal).toHaveBeenCalledOnce()
})

it('keeps the place of a reader whose return moves focus into a visual', async () => {
  const { onReveal, frame } = returnAfterReply()
  act(() => {
    frame.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  })
  await nextFrame()
  expect(onReveal).not.toHaveBeenCalled()
})
