import { createElement, forwardRef, useImperativeHandle } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../src/shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../src/shared/bots/bot-items'
import {
  MobileBotItemActivity,
  type MobileBotItemInitialScrollInstruction
} from './MobileBotItemActivity'

const entryYByKey = vi.hoisted(() => new Map<string, number>())

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
}))
vi.mock('lucide-react-native', () => ({ ChevronDown: 'ChevronDown' }))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../theme/themed-styles', () => ({
  useThemedStyles: () => ({})
}))
vi.mock('./mobile-bot-item-activity-styles', () => ({ styles: {} }))
vi.mock('../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => ({ textMuted: '#888' })
}))
vi.mock('../../theme/mobile-theme', () => ({ pressedStyle: {} }))
vi.mock('../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => false
}))
vi.mock('../MobileBotTextButton', () => ({ MobileBotTextButton: 'MobileBotTextButton' }))
vi.mock('./MobileBotItemFoldedAskCard', () => ({
  MobileBotItemFoldedAskCard: 'MobileBotItemFoldedAskCard'
}))
vi.mock('./MobileBotItemActivityEventLine', () => ({
  MobileBotItemEventLine: 'MobileBotItemEventLine',
  MobileBotItemWorkerLine: 'MobileBotItemWorkerLine'
}))
vi.mock('./MobileBotItemActivityIcon', () => ({
  MobileBotItemActivityIcon: 'MobileBotItemActivityIcon'
}))
vi.mock('../../session/native-chat/transcript/messages/use-mobile-message-time', () => ({
  useMobileMessageTime: () => ({ full: () => 'now', label: () => 'now' })
}))
vi.mock('./bot-item-scroll-position-preference', () => ({
  useBotItemInitialScrollPosition: () => 'last-reply'
}))
vi.mock('./MobileBotItemCommentCard', () => ({
  MobileBotItemCommentCard: forwardRef(function MockCommentCard(
    props: { entry: { key: string } },
    ref
  ) {
    useImperativeHandle(ref, () => ({
      measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => {
        cb(0, entryYByKey.get(props.entry.key) ?? 0, 320, 80)
      }
    }))
    return createElement('CommentCard', { entryKey: props.entry.key })
  })
}))

const BOT = { kind: 'bot' as const, botId: 'bot-a', chatId: 'chat-home' }
const OWNER = { kind: 'owner' as const }

let tree: ReactTestRenderer | null = null
let rafQueue: FrameRequestCallback[] = []
const originalRaf = globalThis.requestAnimationFrame
const originalCancelRaf = globalThis.cancelAnimationFrame

beforeEach(() => {
  entryYByKey.clear()
  rafQueue = []
  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
    rafQueue.push(cb)
    return rafQueue.length
  }
  globalThis.cancelAnimationFrame = (id: number) => {
    if (id >= 1 && id <= rafQueue.length) {
      rafQueue[id - 1] = () => {}
    }
  }
})

afterEach(() => {
  if (tree) {
    act(() => tree!.unmount())
  }
  tree = null
  globalThis.requestAnimationFrame = originalRaf
  globalThis.cancelAnimationFrame = originalCancelRaf
})

function flushRaf() {
  const callbacks = rafQueue.splice(0)
  act(() => {
    for (const cb of callbacks) {
      cb(0)
    }
  })
}

function makeProps(overrides: {
  item?: ReturnType<typeof makeTestBotItem>
  events: readonly BotItemEvent[]
  hasEarlier?: boolean
  initialScrollPosition?: 'bottom' | 'last-reply'
  onInitialScroll: (instruction: MobileBotItemInitialScrollInstruction) => void
}) {
  return {
    viewer: { shareViewer: null },
    item: overrides.item ?? makeTestBotItem(1, { uid: 'item-1', waitingAsk: 'e-ask' }),
    events: overrides.events,
    botName: 'Bot builder',
    attachments: { client: null, onOpenFile: () => {} },
    botAvatar: { kind: 'fallback' as const, label: 'B', color: '#000' },
    pending: { shown: [], retry: () => {}, discard: () => {} },
    onReveal: () => {},
    sent: null,
    asking: false,
    hasEarlier: overrides.hasEarlier ?? false,
    initialScrollPosition: overrides.initialScrollPosition ?? 'last-reply',
    onInitialScroll: overrides.onInitialScroll
  }
}

it('waits for waitingLoading auto-pagination before consuming initial scroll target', () => {
  const onInitialScroll = vi.fn()
  const item = makeTestBotItem(1, { uid: 'item-1', status: 'needs_you', waitingAsk: 'e-ask' })
  // First page (newest events) does not yet contain the waiting ask or the earlier owner comment.
  const newestPage: BotItemEvent[] = [
    { id: 'e-bot-late-1', kind: 'commented', actor: BOT, at: 3, data: { text: 'Later update 1' } },
    { id: 'e-bot-late-2', kind: 'commented', actor: BOT, at: 4, data: { text: 'Later update 2' } }
  ]

  act(() => {
    tree = create(
      createElement(
        MobileBotItemActivity,
        makeProps({ item, events: newestPage, hasEarlier: true, onInitialScroll })
      )
    )
  })
  flushRaf()

  // Must not prematurely record 'top' while waitingLoading is true.
  expect(onInitialScroll).not.toHaveBeenCalled()

  // Earlier page finishes loading, bringing in the owner's comment and the waiting ask after it.
  entryYByKey.set('e-ask', 320)
  const mergedEvents: BotItemEvent[] = [
    { id: 'e-owner', kind: 'commented', actor: OWNER, at: 1, data: { text: 'Owner reply' } },
    {
      id: 'e-ask',
      kind: 'commented',
      actor: BOT,
      at: 2,
      data: { text: 'Question after owner reply', asks: [{ id: 'q1', text: 'Proceed?' }] }
    },
    ...newestPage
  ]

  act(() => {
    tree!.update(
      createElement(
        MobileBotItemActivity,
        makeProps({ item, events: mergedEvents, hasEarlier: false, onInitialScroll })
      )
    )
  })
  flushRaf()

  expect(onInitialScroll).toHaveBeenCalledTimes(1)
  expect(onInitialScroll).toHaveBeenCalledWith({ kind: 'entry', y: 320 })
})

it('preserves single-page top positioning and default bottom behavior', () => {
  const onInitialScroll = vi.fn()
  const item = makeTestBotItem(2, { uid: 'item-2' })
  const events: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Only bot comment' } }
  ]

  act(() => {
    tree = create(
      createElement(
        MobileBotItemActivity,
        makeProps({
          item,
          events,
          hasEarlier: false,
          initialScrollPosition: 'bottom',
          onInitialScroll
        })
      )
    )
  })
  flushRaf()
  expect(onInitialScroll).not.toHaveBeenCalled()

  act(() => {
    tree!.update(
      createElement(
        MobileBotItemActivity,
        makeProps({
          item,
          events,
          hasEarlier: false,
          initialScrollPosition: 'last-reply',
          onInitialScroll
        })
      )
    )
  })
  flushRaf()
  expect(onInitialScroll).toHaveBeenCalledTimes(1)
  expect(onInitialScroll).toHaveBeenCalledWith({ kind: 'top' })
})
