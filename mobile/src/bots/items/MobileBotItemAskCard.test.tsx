import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { documentQueryClient } from '../../test-support/rpc-recording/react-mounting/hook-mount'
import type { BotItemQuestionShape } from '../../../../src/shared/bots/bot-item-ask'
import { makeTestBotItem } from '../../../../src/shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../src/shared/bots/bot-items'
import { Alert } from 'react-native'
import {
  MobileDictationHostContext,
  type MobileDictationHost
} from '../../dictation/mobile-dictation-host-context'
import {
  MobileDictationLiveContext,
  type MobileDictationLive
} from '../../dictation/mobile-dictation-live-context'
import { createMobileDictationMeter } from '../../hooks/mobile-dictation-meter'
import type { UseMobileDictationResult } from '../../hooks/mobile-dictation-session-state'
import { captureMobileNativeChatTextDestination } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatMicProps } from '../../session/native-chat/composer/dictation/MobileNativeChatComposerMic'
import { BotItemCommentMicContext } from './bot-item-comment-mic'
import { useMobileBotItemAskSlot } from './MobileBotItemAskCard'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  ActivityIndicator: 'ActivityIndicator',
  Keyboard: { dismiss: () => {} },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
  Linking: { openURL: () => Promise.resolve() },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
}))
vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronDown: 'ChevronDown',
  ChevronUp: 'ChevronUp',
  CircleAlert: 'CircleAlert',
  Laptop: 'Laptop',
  MessageCircleQuestion: 'MessageCircleQuestion',
  Mic: 'Mic',
  RotateCcw: 'RotateCcw',
  Smartphone: 'Smartphone',
  Square: 'Square',
  X: 'X'
}))
vi.mock(
  '../../session/native-chat/transcript/message-content/MobileNativeChatQuestionText',
  async () => {
    const React = await import('react')
    return {
      MobileNativeChatQuestionText: ({ content }: { content: string }) =>
        React.createElement('Text', null, content)
    }
  }
)
vi.mock('../../components/composer-input/MessageBox', () => ({ MessageBox: 'MessageBox' }))
vi.mock('../../session/native-chat/composer/dictation/MobileNativeChatComposerMic', () => ({
  MobileNativeChatComposerMic: 'MobileNativeChatComposerMic'
}))
vi.mock('../../session/native-chat/composer/dictation/MobileNativeChatDictationLeading', () => ({
  MobileNativeChatDictationLeading: 'MobileNativeChatDictationLeading'
}))
vi.mock(
  '../../session/native-chat/input/session-options/MobileNativeChatOptionPreviewSheet',
  () => ({
    MobileNativeChatOptionPreviewSheet: 'OptionPreviewSheet'
  })
)

type Send = (text: string, answering: { askId: string; skipped: readonly number[] }) => void

let tree: ReactTestRenderer | null = null
let queries: ReturnType<typeof documentQueryClient> | null = null

// Leaving the item: its page, and the card with it, unmounts.
async function close(): Promise<void> {
  if (tree) {
    const shown = tree
    act(() => shown.unmount())
    tree = null
  }
  await queries?.end()
  queries = null
}

afterEach(close)

const reply = (label: string) => ({ label, recommended: false })
const one: BotItemQuestionShape = {
  body: '',
  decisions: [{ question: 'Which branch?', replies: [reply('main'), reply('release')] }]
}
const two: BotItemQuestionShape = {
  body: '',
  decisions: [
    { question: 'Which branch?', replies: [reply('main'), reply('release')] },
    { question: 'Who reviews?', replies: [reply('Ana'), reply('Ben')] }
  ]
}

type Ask = { askId: string; shape: BotItemQuestionShape; open: number[] } | null
const ask1: Ask = { askId: 'e1', shape: one, open: [0] }

type Host = { item: BotItem; events: readonly BotItemEvent[] }

// The host's read: the ask it names (none: null) and the item's status, with no events loaded yet.
const read = (
  waitingAsk: string | null,
  status: BotItem['status'] = 'needs_you',
  events: readonly BotItemEvent[] = []
): Host => ({
  item: makeTestBotItem(1, { status, ...(waitingAsk ? { waitingAsk } : {}) }),
  events
})
const askEvent: BotItemEvent = {
  id: 'e1',
  kind: 'commented',
  actor: { kind: 'bot', botId: 'bot-a', chatId: 'chat-home' },
  data: {
    text: 'Which branch?',
    ask: {
      questions: [{ prompt: 'Which branch?', options: [{ label: 'main' }, { label: 'release' }] }]
    }
  },
  at: 1
}
const answerEvent: BotItemEvent = {
  id: 'e5',
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { text: 'main' },
  at: 2
}

let lastSlot: ReturnType<typeof useMobileBotItemAskSlot> | null = null

function Card({
  itemKey,
  ask,
  host,
  send,
  mic = null,
  dictationHost = null,
  dictationLive = null,
  deferredUntilBottom = false,
  onExpandDeferred
}: {
  itemKey: string
  ask: Ask
  host: Host
  send: Send
  mic?: MobileNativeChatMicProps | null
  dictationHost?: MobileDictationHost | null
  dictationLive?: MobileDictationLive | null
  deferredUntilBottom?: boolean
  onExpandDeferred?: () => void
}) {
  return createElement(
    MobileDictationHostContext.Provider,
    { value: dictationHost },
    createElement(
      MobileDictationLiveContext.Provider,
      { value: dictationLive },
      createElement(
        BotItemCommentMicContext.Provider,
        { value: mic },
        createElement(CardInner, {
          itemKey,
          ask,
          host,
          send,
          deferredUntilBottom,
          onExpandDeferred
        })
      )
    )
  )
}

function CardInner({
  itemKey,
  ask,
  host,
  send,
  deferredUntilBottom = false,
  onExpandDeferred
}: {
  itemKey: string
  ask: Ask
  host: Host
  send: Send
  deferredUntilBottom?: boolean
  onExpandDeferred?: () => void
}) {
  const slot = useMobileBotItemAskSlot({
    itemKey,
    ask,
    online: true,
    replying: false,
    host,
    send,
    commentScope: 'bot-item-comment:item-1',
    deferredUntilBottom,
    onExpandDeferred
  })
  lastSlot = slot
  return slot.card
}

function open(
  itemKey: string,
  ask: Ask = ask1,
  send: Send = () => {},
  host: Host = read(ask?.askId ?? null),
  options?: {
    mic?: MobileNativeChatMicProps | null
    dictationHost?: MobileDictationHost | null
    dictationLive?: MobileDictationLive | null
  }
): void {
  const client = documentQueryClient()
  queries = client
  act(() => {
    tree = create(
      client.wrap(
        createElement(Card, {
          itemKey,
          ask,
          host,
          send,
          mic: options?.mic,
          dictationHost: options?.dictationHost,
          dictationLive: options?.dictationLive
        })
      )
    )
  })
}

// Mocked native leaves render as host strings.
const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

const otherInput = (): ReactTestInstance | undefined =>
  tree!.root.findAll((node) => isHost(node, 'MessageBox'))[0]

const pressable = (label: string): ReactTestInstance =>
  tree!.root.find(
    (node) =>
      isHost(node, 'Pressable') && node.findAll((n) => n.props.children === label).length > 0
  )

function typeOther(text: string): void {
  if (!otherInput()) {
    const row = tree!.root.find((node) => node.props.label === 'Other…')
    act(() => row.props.onPress())
  }
  act(() => otherInput()!.props.onChangeText(text))
}

it('opens the answer card again with the words typed before the item closed', async () => {
  open('host\0bot\0item-1')
  typeOther('Use the hotfix branch')
  await close()

  open('host\0bot\0item-1')
  expect(otherInput()?.props.value).toBe('Use the hotfix branch')
})

it('keeps one item’s typed words off another item', async () => {
  open('host\0bot\0item-2')
  typeOther('Only for item 2')
  await close()

  open('host\0bot\0item-3')
  expect(otherInput()).toBeUndefined()
})

it('keeps the whole card after a Send that didn’t go, though only one line changed since', async () => {
  const ask: Ask = { askId: 'e2', shape: two, open: [0, 1] }
  const send = vi.fn()
  open('host\0bot\0item-4', ask, send)
  typeOther('hotfix')
  await act(async () => pressable('Next').props.onPress())
  typeOther('Cam')
  await act(async () => pressable('Send').props.onPress())
  expect(send).toHaveBeenCalledTimes(1)
  // The host turned it down (too long, say): the card stays, and the first line is shortened.
  act(() => pressable('Step 1').props.onPress())
  typeOther('fix')
  await close()

  open('host\0bot\0item-4', ask, send)
  expect(otherInput()?.props.value).toBe('fix')
  act(() => pressable('Step 2').props.onPress())
  expect(otherInput()?.props.value).toBe('Cam')
})

it('refuses a Send whose combined answers pass one comment’s limit, keeping its words', async () => {
  const ask: Ask = { askId: 'e3', shape: two, open: [0, 1] }
  const send = vi.fn()
  open('host\0bot\0item-11', ask, send)
  // Each answer fits; together, with their question lines, they pass 8000 characters.
  typeOther('a'.repeat(4049))
  await act(async () => pressable('Next').props.onPress())
  typeOther('b'.repeat(4049))
  await act(async () => pressable('Send').props.onPress())
  expect(send).not.toHaveBeenCalled()
  expect(Alert.alert).toHaveBeenCalledTimes(1)
  expect(otherInput()?.props.value).toBe('b'.repeat(4049))
})

it('keeps the card while the host names its ask, though the loaded history doesn’t show it yet', async () => {
  open('host\0bot\0item-5')
  typeOther('Ship it')
  await close()

  // The page read the item, but not yet the older events that hold the ask.
  open('host\0bot\0item-5', null, undefined, read('e1'))
  await close()
  open('host\0bot\0item-5')
  expect(otherInput()?.props.value).toBe('Ship it')
})

it('drops the card once the item closes', async () => {
  open('host\0bot\0item-7')
  typeOther('Ship it')
  await close()

  open('host\0bot\0item-7', null, undefined, read(null, 'done'))
  await close()
  open('host\0bot\0item-7')
  expect(otherInput()).toBeUndefined()
})

it('opens a newer ask’s card empty, and forgets the replaced ask’s words', async () => {
  open('host\0bot\0item-6')
  typeOther('For the first question')
  await close()

  open('host\0bot\0item-6', { askId: 'e9', shape: one, open: [0] })
  expect(otherInput()).toBeUndefined()
  await close()
  open('host\0bot\0item-6')
  expect(otherInput()).toBeUndefined()
})

it('drops the card once the loaded history shows its ask answered and the host names none', async () => {
  open('host\0bot\0item-8')
  typeOther('A long answer, never sent')
  await close()

  // Answered elsewhere (a short pick on desktop, say): the item works on, waiting on nothing.
  open('host\0bot\0item-8', null, undefined, read(null, 'working', [askEvent, answerEvent]))
  await close()
  open('host\0bot\0item-8')
  expect(otherInput()).toBeUndefined()
})

it('keeps the card when the host names no ask but its event isn’t loaded yet', async () => {
  open('host\0bot\0item-9')
  typeOther('Still typing')
  await close()

  open('host\0bot\0item-9', null, undefined, read(null, 'working'))
  await close()
  open('host\0bot\0item-9')
  expect(otherInput()?.props.value).toBe('Still typing')
})

it('keeps a newer ask’s card when an older item read still names the earlier ask', async () => {
  const newer: Ask = { askId: 'e9', shape: one, open: [0] }
  open('host\0bot\0item-10', newer)
  typeOther('For the newer question')
  await close()

  // A read split across two moments: the item from before e9, the events after it.
  open('host\0bot\0item-10', newer, undefined, read('e1'))
  await close()
  open('host\0bot\0item-10', newer)
  expect(otherInput()?.props.value).toBe('For the newer question')
})

it('wires voice dictation into Other…, appends cleanly into existing text, and keeps Send enabled', async () => {
  const onMicPress = vi.fn()
  const send = vi.fn()
  open('host\0bot\0item-voice-1', ask1, send, read('e1'), {
    mic: { onMicPress, micActive: false, micStarting: false, micProcessing: false }
  })
  typeOther('show me')
  const trailing = otherInput()?.props.trailing
  expect(trailing).toBeTruthy()
  expect(trailing.props.targetScope).toBe('bot-item-ask:host\0bot\0item-voice-1:e1:0')
  // Idle with no attach button uses the compact inline row (no empty bottom bar).
  expect(otherInput()?.props.inline).toBe(true)
  expect(otherInput()?.props.leading).toBeUndefined()

  // Focus the Other… input, capture dictation target, and land a transcript.
  act(() => otherInput()!.props.onFocus())
  const destination = captureMobileNativeChatTextDestination()
  expect(destination?.scope).toBe('bot-item-ask:host\0bot\0item-voice-1:e1:0')
  act(() => {
    expect(destination?.insert('visually how it works')).toBe(true)
  })
  expect(otherInput()?.props.value).toBe('show me visually how it works')
  await act(async () => pressable('Send').props.onPress())
  expect(send).toHaveBeenCalledWith('show me visually how it works', { askId: 'e1', skipped: [] })
})

it('keeps the ask card visible while dictating in Other… but defers it when dictating in the comment box', () => {
  const idle: UseMobileDictationResult = {
    status: 'idle',
    isStarting: false,
    isRecording: false,
    isProcessing: false,
    transcriptSoFar: '',
    error: null,
    failure: null,
    engine: null,
    start: async () => {},
    stop: async () => {},
    retry: async () => {},
    cancel: async () => {},
    meter: createMobileDictationMeter()
  }
  const makeHost = (scope: string): MobileDictationHost => ({
    owner: {
      instance: {},
      sessionKey: 'session',
      client: null,
      hostId: 'host',
      target: { field: 'chat', scope },
      title: 'Item',
      href: '/h/host/session/wt',
      paneKey: undefined,
      dictationMode: 'toggle',
      silenceSeconds: null,
      removeFillerWords: true,
      dictationTerms: undefined,
      worktreeId: 'wt',
      computerName: null
    },
    start: async () => {},
    stop: () => {},
    announce: () => {},
    attach: () => () => {},
    refresh: () => {},
    subscribe: () => () => {},
    getDictation: () => idle,
    getIdleDictation: () => idle,
    getUnderway: () => true
  })

  open('host\0bot\0item-voice-2', ask1, () => {}, read('e1'), {
    mic: { onMicPress: vi.fn(), micActive: true, micStarting: false, micProcessing: false },
    dictationHost: makeHost('bot-item-ask:host\0bot\0item-voice-2:e1:0')
  })
  expect(lastSlot?.askShown).toBe(true)
  // Option rows and Send lock while dictating so active recording controls cannot unmount mid-speech.
  expect(tree!.root.find((node) => node.props.label === 'main').props.disabled).toBe(true)
  expect(pressable('Send').props.disabled).toBe(true)

  open('host\0bot\0item-voice-3', ask1, () => {}, read('e1'), {
    mic: { onMicPress: vi.fn(), micActive: true, micStarting: false, micProcessing: false },
    dictationHost: makeHost('bot-item-comment:item-1')
  })
  expect(lastSlot?.askShown).toBe(false)
})

it('saves a late transcript to the ask draft after unmount and cleans up focused destination', async () => {
  open('host\0bot\0item-voice-4', ask1, () => {}, read('e1'), {
    mic: { onMicPress: vi.fn(), micActive: false, micStarting: false, micProcessing: false }
  })
  typeOther('Wait for')
  act(() => otherInput()!.props.onFocus())
  const destination = captureMobileNativeChatTextDestination()
  expect(destination).toBeDefined()

  await close()
  expect(captureMobileNativeChatTextDestination()).toBeUndefined()
  expect(destination?.insert('CI first')).toBe(true)

  open('host\0bot\0item-voice-4', ask1, () => {}, read('e1'))
  expect(otherInput()?.props.value).toBe('Wait for CI first')
})

it('refuses a late transcript for a question answered elsewhere without corrupting remaining steps', () => {
  const mic = { onMicPress: vi.fn(), micActive: false, micStarting: false, micProcessing: false }
  const bothOpen: Ask = { askId: 'e12', shape: two, open: [0, 1] }
  open('host\0bot\0item-voice-5', bothOpen, () => {}, read('e12'), { mic })
  typeOther('draft for q0')
  act(() => otherInput()!.props.onFocus())
  const q0Destination = captureMobileNativeChatTextDestination()
  expect(q0Destination).toBeDefined()

  // Question 0 is answered elsewhere while recording: only question 1 remains open (without Other… selected).
  const onlyQ1: Ask = { askId: 'e12', shape: two, open: [1] }
  act(() => {
    tree!.update(
      queries!.wrap(
        createElement(Card, {
          itemKey: 'host\0bot\0item-voice-5',
          ask: onlyQ1,
          host: read('e12'),
          send: () => {},
          mic
        })
      )
    )
  })
  expect(otherInput()).toBeUndefined()
  expect(q0Destination?.insert('late words for q0')).toBe(false)
  const otherRow = tree!.root.find((node) => node.props.label === 'Other…')
  act(() => otherRow.props.onPress())
  expect(otherInput()?.props.value).toBe('')
})

it('updates live Other… state when a retried transcript lands after toggling away and back', () => {
  const mic = { onMicPress: vi.fn(), micActive: false, micStarting: false, micProcessing: false }
  open('host\0bot\0item-voice-6', ask1, () => {}, read('e1'), { mic })
  typeOther('start')
  act(() => otherInput()!.props.onFocus())
  const captured = captureMobileNativeChatTextDestination()
  expect(captured).toBeDefined()

  // Toggle to another option (unmounting AskOtherInput) and back to Other… while the card stays mounted.
  act(() => tree!.root.find((node) => node.props.label === 'main').props.onPress())
  expect(otherInput()).toBeUndefined()
  act(() => tree!.root.find((node) => node.props.label === 'Other…').props.onPress())
  expect(otherInput()?.props.value).toBe('start')

  act(() => {
    expect(captured?.insert('retried words')).toBe(true)
  })
  expect(otherInput()?.props.value).toBe('start retried words')
})

it('expands from inline to stacked dictation bar while recording or showing a kept failure', () => {
  const activeMic = {
    onMicPress: vi.fn(),
    micActive: true,
    micStarting: false,
    micProcessing: false
  }
  const idleMic = {
    onMicPress: vi.fn(),
    micActive: false,
    micStarting: false,
    micProcessing: false
  }
  const failedLive: MobileDictationLive = {
    meter: createMobileDictationMeter(),
    engine: null,
    computerName: null,
    cancel: vi.fn(),
    failureReason: 'Couldn’t transcribe',
    retry: vi.fn()
  }
  open('host\0bot\0item-voice-7', ask1, () => {}, read('e1'), { mic: idleMic })
  typeOther('hello')
  expect(otherInput()?.props.inline).toBe(true)
  expect(otherInput()?.props.leading).toBeUndefined()

  act(() => {
    tree!.update(
      queries!.wrap(
        createElement(Card, {
          itemKey: 'host\0bot\0item-voice-7',
          ask: ask1,
          host: read('e1'),
          send: () => {},
          mic: activeMic
        })
      )
    )
  })
  expect(otherInput()?.props.inline).toBe(false)
  expect(otherInput()?.props.leading).toBeTruthy()

  act(() => {
    tree!.update(
      queries!.wrap(
        createElement(Card, {
          itemKey: 'host\0bot\0item-voice-7',
          ask: ask1,
          host: read('e1'),
          send: () => {},
          mic: idleMic,
          dictationLive: failedLive
        })
      )
    )
  })
  expect(otherInput()?.props.inline).toBe(false)
  expect(otherInput()?.props.leading).toBeTruthy()
})

it('folds to the strip while deferredUntilBottom is true and notifies on manual expand', () => {
  const onExpandDeferred = vi.fn()
  queries = documentQueryClient()
  act(() => {
    tree = create(
      queries!.wrap(
        createElement(Card, {
          itemKey: 'host\0bot\0item-deferred-1',
          ask: ask1,
          host: read('e1'),
          send: () => {},
          deferredUntilBottom: true,
          onExpandDeferred
        })
      )
    )
  })

  expect(lastSlot?.askOpen).toBe(true)
  expect(lastSlot?.askShown).toBe(false)
  expect(lastSlot?.strip?.title).toBe('Which branch?')

  // Tapping the strip notifies the deferral controller so the reader can expand manually.
  act(() => lastSlot!.strip!.expand())
  expect(onExpandDeferred).toHaveBeenCalledTimes(1)

  // Clearing deferredUntilBottom expands the card.
  act(() => {
    tree!.update(
      queries!.wrap(
        createElement(Card, {
          itemKey: 'host\0bot\0item-deferred-1',
          ask: ask1,
          host: read('e1'),
          send: () => {},
          deferredUntilBottom: false,
          onExpandDeferred
        })
      )
    )
  })
  expect(lastSlot?.askShown).toBe(true)
  expect(lastSlot?.strip).toBeNull()

  // Folding manually after reveal keeps the card collapsed to its strip.
  act(() => lastSlot!.fold())
  expect(lastSlot?.askShown).toBe(false)
  expect(lastSlot?.strip?.title).toBe('Which branch?')
})
