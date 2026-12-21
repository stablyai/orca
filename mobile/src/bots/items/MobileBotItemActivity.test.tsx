import { createElement, forwardRef, useImperativeHandle } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../src/shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../src/shared/bots/items/bot-items'
import {
  MobileBotItemActivity,
  type MobileBotItemInitialScrollInstruction
} from './MobileBotItemActivity'

const prefState = vi.hoisted(() => ({
  position: 'last-reply' as 'bottom' | 'last-reply',
  ready: true
}))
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
  useThemedStyles: () => ({}),
  themedStyleSheet: (fn: unknown) => fn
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
vi.mock('./MobileBotItemCommentWaitCard', () => ({
  MobileBotItemCommentWaitCard: () => null
}))
vi.mock('../../session/native-chat/transcript/messages/use-mobile-message-time', () => ({
  useMobileMessageTime: () => ({ full: () => 'now', label: () => 'now' })
}))
vi.mock('./bot-item-scroll-position-preference', () => ({
  useBotItemInitialScrollPosition: () => prefState.position,
  useBotItemInitialScrollPositionState: () => ({
    position: prefState.position,
    ready: prefState.ready
  })
}))
vi.mock('./MobileBotItemCommentCard', () => ({
  MobileBotItemCommentCard: forwardRef(function MockCommentCard(
    props: { entry: { key: string }; onShowQuestion?: (() => void) | null },
    ref
  ) {
    useImperativeHandle(ref, () => ({
      measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => {
        cb(0, entryYByKey.get(props.entry.key) ?? 0, 320, 80)
      }
    }))
    return createElement('CommentCard', {
      entryKey: props.entry.key,
      onShowQuestion: props.onShowQuestion
    })
  })
}))

const BOT = { kind: 'bot' as const, botId: 'bot-a', chatId: 'chat-home' }
const OWNER = { kind: 'owner' as const }

let tree: ReactTestRenderer | null = null
let rafQueue: FrameRequestCallback[] = []
const originalRaf = globalThis.requestAnimationFrame
const originalCancelRaf = globalThis.cancelAnimationFrame

beforeEach(() => {
  prefState.position = 'last-reply'
  prefState.ready = true
  entryYByKey.clear()
  rafQueue = []
  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
    rafQueue.push(cb)
    return rafQueue.length
  }
  globalThis.cancelAnimationFrame = (id?: number | null) => {
    if (typeof id === 'number' && id >= 1 && id <= rafQueue.length) {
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
  viewer?: {
    shareViewer?: {
      accountId: string
      ownerName: string | null
      teammates: { accountId: string; name: string }[]
    }
  }
  item?: ReturnType<typeof makeTestBotItem>
  events: readonly BotItemEvent[]
  hasEarlier?: boolean
  initialScrollPosition?: 'bottom' | 'last-reply'
  onInitialScroll: (instruction: MobileBotItemInitialScrollInstruction) => void
  onReveal?: (y: number, height: number, animated: boolean) => void
  readerMoved?: boolean
}) {
  return {
    viewer: overrides.viewer ?? { shareViewer: undefined },
    item: overrides.item ?? makeTestBotItem(1, { uid: 'item-1', waitingAsk: 'e-ask' }),
    events: overrides.events,
    botName: 'Bot builder',
    attachments: { client: null, onOpenFile: () => {} },
    botAvatar: { kind: 'mascot' as const, id: 'A1' as const },
    pending: { shown: [], retry: () => {}, discard: () => {} },
    onReveal: overrides.onReveal ?? (() => {}),
    sent: null,
    asking: false,
    hasEarlier: overrides.hasEarlier ?? false,
    initialScrollPosition: overrides.initialScrollPosition ?? 'last-reply',
    onInitialScroll: overrides.onInitialScroll,
    readerMoved: overrides.readerMoved ?? false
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
      data: {
        text: 'Question after owner reply',
        ask: {
          questions: [{ prompt: 'Proceed?', options: [{ label: 'Yes' }] }]
        }
      }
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

it('under last-reply without a liveAsk, folds through the owner reply and scrolls to recent[0] rather than top', () => {
  const onInitialScroll = vi.fn()
  const item = makeTestBotItem(3, { uid: 'item-3', status: 'working', waitingAsk: undefined })
  const events: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Old' } },
    { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Owner reply' } },
    { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Unread 1' } },
    { id: 'e4', kind: 'commented', actor: BOT, at: 4, data: { text: 'Unread 2' } }
  ]
  entryYByKey.set('e3', 180)

  act(() => {
    tree = create(
      createElement(MobileBotItemActivity, makeProps({ item, events, onInitialScroll }))
    )
  })
  flushRaf()

  const showEarlier = tree!.root.findAllByProps({ testID: 'bot-item-show-earlier' })
  expect(showEarlier).toHaveLength(1)
  const shownCards = tree!.root.findAllByType('CommentCard' as never)
  expect(shownCards.map((node) => node.props.entryKey)).toEqual(['e3', 'e4'])
  expect(onInitialScroll).toHaveBeenCalledTimes(1)
  expect(onInitialScroll).toHaveBeenCalledWith({ kind: 'entry', y: 180 })
})

it('keeps the before-entry fold latched when liveAsk clears and waits for AsyncStorage hydration before latching', () => {
  const onInitialScroll = vi.fn()
  prefState.position = 'bottom'
  prefState.ready = false
  const askItem = makeTestBotItem(4, { uid: 'item-4', status: 'needs_you', waitingAsk: 'e3' })
  const events: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Old' } },
    { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Owner reply' } },
    {
      id: 'e3',
      kind: 'commented',
      actor: BOT,
      at: 3,
      data: {
        text: 'Proceed?',
        ask: {
          context: 'Details',
          questions: [{ prompt: 'Proceed?', options: [{ label: 'Yes' }] }]
        }
      }
    }
  ]
  entryYByKey.set('e3', 240)

  const propsWithoutOverride = (item: typeof askItem, evts: BotItemEvent[]) => ({
    ...makeProps({ item, events: evts, onInitialScroll }),
    initialScrollPosition: undefined
  })

  // While AsyncStorage is hydrating, neither fold nor initial scroll should fire.
  act(() => {
    tree = create(createElement(MobileBotItemActivity, propsWithoutOverride(askItem, events)))
  })
  flushRaf()
  expect(tree!.root.findAllByProps({ testID: 'bot-item-show-earlier' })).toHaveLength(0)
  expect(onInitialScroll).not.toHaveBeenCalled()

  // Hydration finishes with 'last-reply'.
  prefState.position = 'last-reply'
  prefState.ready = true
  act(() => {
    tree!.update(createElement(MobileBotItemActivity, propsWithoutOverride(askItem, events)))
  })
  flushRaf()
  expect(tree!.root.findAllByProps({ testID: 'bot-item-show-earlier' })).toHaveLength(1)
  expect(onInitialScroll).toHaveBeenCalledTimes(1)
  expect(onInitialScroll).toHaveBeenCalledWith({ kind: 'entry', y: 240 })

  // Answering the ask clears liveAsk; fold must stay latched instead of suddenly expanding.
  const workingItem = makeTestBotItem(4, {
    uid: 'item-4',
    status: 'working',
    waitingAsk: undefined
  })
  const answeredEvents: BotItemEvent[] = [
    ...events,
    { id: 'e4', kind: 'commented', actor: OWNER, at: 4, data: { text: 'Yes', answers: 'e3' } }
  ]
  act(() => {
    tree!.update(
      createElement(MobileBotItemActivity, propsWithoutOverride(workingItem, answeredEvents))
    )
  })
  flushRaf()
  expect(tree!.root.findAllByProps({ testID: 'bot-item-show-earlier' })).toHaveLength(1)
  expect(onInitialScroll).toHaveBeenCalledTimes(1)
})

it('keeps a replaced ask in recent expanded after manual open even when a new owner reply arrives', () => {
  const onInitialScroll = vi.fn()
  const item = makeTestBotItem(5, { uid: 'item-5', status: 'needs_you', waitingAsk: 'e4' })
  const initialEvents: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Old' } },
    { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Owner reply' } },
    {
      id: 'e3',
      kind: 'commented',
      actor: BOT,
      at: 3,
      data: {
        text: 'First ask',
        ask: { questions: [{ prompt: 'Option A?', options: [{ label: 'Yes' }] }] }
      }
    },
    {
      id: 'e4',
      kind: 'commented',
      actor: BOT,
      at: 4,
      data: {
        text: 'Second ask',
        ask: { questions: [{ prompt: 'Option B?', options: [{ label: 'Yes' }] }] }
      }
    }
  ]

  act(() => {
    tree = create(
      createElement(
        MobileBotItemActivity,
        makeProps({ item, events: initialEvents, onInitialScroll })
      )
    )
  })
  flushRaf()

  // e3 is replaced but stays expanded because it sits at expandFromIndex.
  expect(tree!.root.findAllByType('MobileBotItemFoldedAskCard' as never)).toHaveLength(0)

  const showEarlier = tree!.root.findByProps({ testID: 'bot-item-show-earlier' })
  act(() => {
    showEarlier.props.onPress()
  })
  expect(tree!.root.findAllByProps({ testID: 'bot-item-show-earlier' })).toHaveLength(0)

  // Answering e4 and adding a follow-up shifts lastReplyView.expandFromIndex past e3,
  // but e3 (replaced) must stay expanded during the same visit because expandBoundaryKey stayed at e3.
  const updatedEvents: BotItemEvent[] = [
    ...initialEvents,
    { id: 'e5', kind: 'commented', actor: OWNER, at: 5, data: { text: 'Yes', answers: 'e4' } },
    { id: 'e6', kind: 'commented', actor: BOT, at: 6, data: { text: 'Follow-up' } }
  ]
  const workingItem = makeTestBotItem(5, {
    uid: 'item-5',
    status: 'working',
    waitingAsk: undefined
  })
  act(() => {
    tree!.update(
      createElement(
        MobileBotItemActivity,
        makeProps({ item: workingItem, events: updatedEvents, onInitialScroll })
      )
    )
  })
  flushRaf()

  // e4 is answered and folds; e3 (replaced) stays expanded as a CommentCard.
  expect(tree!.root.findAllByType('MobileBotItemFoldedAskCard' as never)).toHaveLength(1)
  expect(
    tree!.root.findAllByType('CommentCard' as never).map((node) => node.props.entryKey)
  ).toEqual(['e1', 'e2', 'e3', 'e5', 'e6'])
})

it('expands a before-entry fold when jumping to a quoted question in earlier entries', () => {
  const onInitialScroll = vi.fn()
  const onReveal = vi.fn()
  const item = makeTestBotItem(6, { uid: 'item-6', status: 'working', waitingAsk: undefined })
  const events: BotItemEvent[] = [
    {
      id: 'e1',
      kind: 'commented',
      actor: BOT,
      at: 1,
      data: {
        text: 'Earlier ask',
        ask: { questions: [{ prompt: 'Ship it?', options: [{ label: 'Yes' }] }] }
      }
    },
    { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Yes', answers: 'e1' } },
    {
      id: 'e3',
      kind: 'commented',
      actor: OWNER,
      at: 3,
      data: { text: 'Following up', answers: 'e1' }
    }
  ]
  entryYByKey.set('e1', 120)

  act(() => {
    tree = create(
      createElement(MobileBotItemActivity, makeProps({ item, events, onInitialScroll, onReveal }))
    )
  })
  flushRaf()

  expect(tree!.root.findAllByProps({ testID: 'bot-item-show-earlier' })).toHaveLength(1)
  const replyCard = tree!.root
    .findAllByType('CommentCard' as never)
    .find((node) => node.props.entryKey === 'e3')
  expect(replyCard).toBeDefined()

  act(() => {
    replyCard!.props.onShowQuestion()
  })
  flushRaf()

  expect(tree!.root.findAllByProps({ testID: 'bot-item-show-earlier' })).toHaveLength(0)
  expect(onReveal).toHaveBeenCalledWith(120, 80, true)
})

it('does not force fold or run initial scroll when waitingLoading clears after readerMoved', () => {
  const onInitialScroll = vi.fn()
  const item = makeTestBotItem(7, { uid: 'item-7', status: 'needs_you', waitingAsk: 'e-ask' })
  const newestPage: BotItemEvent[] = [
    { id: 'e-late', kind: 'commented', actor: BOT, at: 3, data: { text: 'Late update' } }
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

  const mergedEvents: BotItemEvent[] = [
    { id: 'e-owner', kind: 'commented', actor: OWNER, at: 1, data: { text: 'Owner reply' } },
    {
      id: 'e-ask',
      kind: 'commented',
      actor: BOT,
      at: 2,
      data: {
        text: 'Question',
        ask: { questions: [{ prompt: 'Proceed?', options: [{ label: 'Yes' }] }] }
      }
    },
    ...newestPage
  ]
  entryYByKey.set('e-ask', 200)

  act(() => {
    tree!.update(
      createElement(
        MobileBotItemActivity,
        makeProps({
          item,
          events: mergedEvents,
          hasEarlier: false,
          readerMoved: true,
          onInitialScroll
        })
      )
    )
  })
  flushRaf()

  expect(tree!.root.findAllByProps({ testID: 'bot-item-show-earlier' })).toHaveLength(0)
  expect(onInitialScroll).not.toHaveBeenCalled()
})

it('keeps a shared-bot ask answered by a teammate expanded when it is the initial target', () => {
  const onInitialScroll = vi.fn()
  const viewer = {
    shareViewer: {
      accountId: 'acc-self',
      ownerName: 'Owner',
      teammates: [{ accountId: 'acc-teammate', name: 'Teammate' }]
    }
  }
  const selfActor = {
    kind: 'owner' as const,
    person: { accountId: 'acc-self', name: 'Self' }
  }
  const teammateActor = {
    kind: 'owner' as const,
    person: { accountId: 'acc-teammate', name: 'Teammate' }
  }
  const item = makeTestBotItem(8, { uid: 'item-8', status: 'working', waitingAsk: undefined })
  const events: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: selfActor, at: 1, data: { text: 'My last reply' } },
    {
      id: 'e2',
      kind: 'commented',
      actor: BOT,
      at: 2,
      data: {
        text: 'Shared ask',
        ask: { questions: [{ prompt: 'Ship to staging?', options: [{ label: 'Yes' }] }] }
      }
    },
    {
      id: 'e3',
      kind: 'commented',
      actor: teammateActor,
      at: 3,
      data: { text: 'Yes', answers: 'e2' }
    }
  ]
  entryYByKey.set('e2', 160)

  act(() => {
    tree = create(
      createElement(MobileBotItemActivity, makeProps({ viewer, item, events, onInitialScroll }))
    )
  })
  flushRaf()

  expect(tree!.root.findAllByType('MobileBotItemFoldedAskCard' as never)).toHaveLength(0)
  expect(
    tree!.root.findAllByType('CommentCard' as never).map((node) => node.props.entryKey)
  ).toEqual(['e2', 'e3'])
  expect(onInitialScroll).toHaveBeenCalledTimes(1)
  expect(onInitialScroll).toHaveBeenCalledWith({ kind: 'entry', y: 160 })
})
