import { createElement, createRef, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { TextInputInstance } from 'react-native'
import { MobileDictationLiveContext } from '../../../../dictation/mobile-dictation-live-context'
import { createMobileDictationMeter } from '../../../../hooks/mobile-dictation-meter'
import { captureMobileNativeChatTextDestination } from '../drafts/mobile-native-chat-draft-inputs'
import {
  closeMobileNativeChatTabDraft,
  setMobileNativeChatDraftText,
  useMobileNativeChatDraft
} from '../drafts/mobile-native-chat-draft-store'
import { MobileNativeChatComposerMic } from '../dictation/MobileNativeChatComposerMic'
import { useMobileNativeChatComposerDictation } from '../dictation/use-mobile-native-chat-composer-dictation'
import { MobileNativeChatComposerSendSlot } from './MobileNativeChatComposerSendSlot'

vi.mock('../../../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageCode: 'en', languageTag: 'en-US' }]
}))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => true,
  useReducedMotionEnabled: () => true
}))
vi.mock('react-native', () => {
  class AnimatedValue {
    value: number
    constructor(initial: number) {
      this.value = initial
    }
    setValue(next: number) {
      this.value = next
    }
    stopAnimation() {}
    interpolate() {
      return this.value
    }
  }
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(true),
      addEventListener: () => ({ remove() {} })
    },
    ActivityIndicator: 'ActivityIndicator',
    Animated: {
      Value: AnimatedValue,
      View: 'AnimatedView',
      timing: (_val: AnimatedValue, _cfg: unknown) => ({
        start: (cb?: (result: { finished: boolean }) => void) => cb?.({ finished: true })
      })
    },
    Easing: { bezier: () => (t: number) => t },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
    Pressable: 'Pressable',
    StyleSheet: {
      absoluteFill: {},
      create: (styles: unknown) => styles,
      hairlineWidth: 1
    },
    Text: 'Text',
    View: 'View'
  }
})
vi.mock('../../../../dictation/MobileDictationGrapeDots', () => ({
  MobileDictationGrapeDots: () => null
}))
vi.mock('lucide-react-native', () => ({
  ArrowUp: 'ArrowUp',
  CornerDownRight: 'CornerDownRight',
  ListEnd: 'ListEnd',
  Mic: 'Mic',
  RotateCcw: 'RotateCcw',
  Square: 'Square'
}))
vi.mock('../../../../components/sheets/ActionSheetModal', () => ({
  ActionSheetModal: () => null
}))
// react-native-css and Reanimated don't load under vitest; the dictation controls' Paper primitives
// render as plain hosts.
vi.mock('../../../../ui/primitives', () => ({
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View',
  MotionSurface: 'View',
  cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ')
}))
vi.mock('../../../../components/motion/css-transition', () => ({ cssTransition: () => ({}) }))
vi.mock('../../../../ui/components/Progress', () => ({ Spinner: () => 'ActivityIndicator' }))

let tree: ReactTestRenderer | null = null
const openedScopes: string[] = []

afterEach(() => {
  if (tree) {
    act(() => tree?.unmount())
    tree = null
  }
  while (openedScopes.length > 0) {
    const scope = openedScopes.pop()
    if (scope) {
      closeMobileNativeChatTabDraft(scope)
    }
  }
})

type SlotOverrides = Partial<Parameters<typeof MobileNativeChatComposerSendSlot>[0]>

function buildSlotProps(
  overrides: SlotOverrides = {}
): Parameters<typeof MobileNativeChatComposerSendSlot>[0] {
  return {
    fieldRef: createRef<TextInputInstance | null>(),
    value: '',
    draftScopeKey: 'host\0wt\0tab',
    attachmentCount: 0,
    structured: null,
    agent: 'claude',
    snapshot: undefined,
    followUp: null,
    steerHead: undefined,
    pickerOpen: false,
    canSend: false,
    sending: false,
    sendDisabled: false,
    attaching: false,
    stop: null,
    mic: createElement(MobileNativeChatComposerMic, {
      onMicPress: vi.fn(),
      disabled: false,
      filled: true
    }),
    micLive: false,
    onSend: vi.fn(),
    onWidth: vi.fn(),
    ...overrides
  }
}

function renderSlot(
  overrides: SlotOverrides = {},
  live: React.ContextType<typeof MobileDictationLiveContext> = null
): ReactTestRenderer {
  const element = createElement(
    MobileDictationLiveContext.Provider,
    { value: live },
    createElement(MobileNativeChatComposerSendSlot, buildSlotProps(overrides))
  )
  if (!tree) {
    act(() => {
      tree = create(element)
    })
  } else {
    act(() => {
      tree?.update(element)
    })
  }
  return tree!
}

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

function buttonsByLabel(root: ReactTestInstance, label: string): ReactTestInstance[] {
  return root.findAll(
    (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === label
  )
}

it('keeps the dictation mic visible next to Send for typed text, quotes, and attachments', () => {
  // Empty draft: mic holds the slot alone so the idle pill stays uncluttered.
  const renderer = renderSlot({ value: '', canSend: false })
  expect(buttonsByLabel(renderer.root, 'Dictate')).toHaveLength(1)
  expect(buttonsByLabel(renderer.root, 'Send message')).toHaveLength(0)

  // Typed text: both mic and enabled Send sit side by side.
  renderSlot({ value: 'Check the migration script', canSend: true })
  expect(buttonsByLabel(renderer.root, 'Dictate')).toHaveLength(1)
  const sendWithText = buttonsByLabel(renderer.root, 'Send message')
  expect(sendWithText).toHaveLength(1)
  expect(sendWithText[0]?.props.disabled).toBe(false)

  // Quoted message: mic stays visible beside Send.
  renderSlot({ value: '> Previous answer\n\n', canSend: true })
  expect(buttonsByLabel(renderer.root, 'Dictate')).toHaveLength(1)
  expect(buttonsByLabel(renderer.root, 'Send message')).toHaveLength(1)

  // Attachment-only draft: mic stays visible beside Send.
  renderSlot({ value: '', attachmentCount: 1, canSend: true })
  expect(buttonsByLabel(renderer.root, 'Dictate')).toHaveLength(1)
  expect(buttonsByLabel(renderer.root, 'Send message')).toHaveLength(1)

  // Dictation disabled: mic stays hidden and Send renders normally.
  renderSlot({ value: 'Draft text', canSend: true, mic: null })
  expect(buttonsByLabel(renderer.root, 'Dictate')).toHaveLength(0)
  expect(buttonsByLabel(renderer.root, 'Send message')).toHaveLength(1)
})

it('keeps the mic mounted beside disabled Send while recording or processing on a draft, and yields Send to Retry on failure', () => {
  const onStop = vi.fn()
  const micNode = (opts: { micActive?: boolean; micProcessing?: boolean }): ReactNode =>
    createElement(MobileNativeChatComposerMic, {
      onMicPress: vi.fn(),
      disabled: false,
      filled: true,
      ...opts
    })

  // Start idle with an existing draft so we can verify the mic stays mounted across the hold/tap lifecycle.
  const renderer = renderSlot({
    value: 'Existing draft',
    canSend: true,
    attaching: false,
    micLive: false,
    stop: { onStop, held: false },
    mic: micNode({})
  })
  const micIdle = renderer.root.findByType(MobileNativeChatComposerMic)

  // Recording into an existing draft while the agent works: mic stays mounted beside disabled Send, never flashing Stop.
  renderSlot({
    value: 'Existing draft',
    canSend: false,
    attaching: true,
    micLive: true,
    stop: { onStop, held: false },
    mic: micNode({ micActive: true })
  })
  expect(renderer.root.findByType(MobileNativeChatComposerMic)).toBe(micIdle)
  expect(buttonsByLabel(renderer.root, 'Stop and insert')).toHaveLength(1)
  const sendWhileRecording = buttonsByLabel(renderer.root, 'Send message')
  expect(sendWhileRecording).toHaveLength(1)
  expect(sendWhileRecording[0]?.props.disabled).toBe(true)
  expect(buttonsByLabel(renderer.root, 'Stop the agent')).toHaveLength(0)

  // Transcribing after stop: mic spinner stays mounted beside disabled Send without flashing Stop.
  renderSlot({
    value: 'Existing draft',
    canSend: false,
    attaching: true,
    micLive: true,
    stop: { onStop, held: false },
    mic: micNode({ micProcessing: true })
  })
  expect(renderer.root.findByType(MobileNativeChatComposerMic)).toBe(micIdle)
  expect(buttonsByLabel(renderer.root, 'Finishing dictation')).toHaveLength(1)
  expect(buttonsByLabel(renderer.root, 'Send message')[0]?.props.disabled).toBe(true)
  expect(buttonsByLabel(renderer.root, 'Stop the agent')).toHaveLength(0)

  // Dictation failed with kept recording: Send yields its room to Retry.
  renderSlot(
    {
      value: 'Existing draft',
      canSend: true,
      micLive: false,
      mic: micNode({})
    },
    {
      meter: createMobileDictationMeter(),
      cancel: vi.fn(),
      retry: vi.fn(),
      engine: null,
      computerName: null,
      failureReason: 'Connection lost'
    }
  )
  expect(buttonsByLabel(renderer.root, 'Retry dictation')).toHaveLength(1)
  expect(buttonsByLabel(renderer.root, 'Send message')).toHaveLength(0)
})

it('appends consecutive dictation segments to quoted and typed drafts without replacing or auto-sending, and preserves drafts on cancel', () => {
  const scope = 'host\0wt\0dictation-append-test'
  openedScopes.push(scope)
  const onSend = vi.fn()
  const onMicPress = vi.fn()
  const carets: number[] = []
  let latestDraft = ''

  function DraftHarness() {
    const value = useMobileNativeChatDraft(scope)
    latestDraft = value
    useMobileNativeChatComposerDictation({
      draftScopeKey: scope,
      value,
      insertDictation: undefined,
      placeCaret: (at) => carets.push(at)
    })
    return createElement(
      MobileNativeChatComposerSendSlot,
      buildSlotProps({
        value,
        draftScopeKey: scope,
        canSend: value.trim() !== '',
        mic: createElement(MobileNativeChatComposerMic, {
          onMicPress,
          targetScope: scope,
          disabled: false,
          filled: true
        }),
        onSend
      })
    )
  }

  act(() => {
    setMobileNativeChatDraftText(scope, '> Quoted line\n\n')
    tree = create(createElement(DraftHarness))
  })
  const micButton = buttonsByLabel(tree!.root, 'Dictate')
  expect(micButton).toHaveLength(1)
  expect(buttonsByLabel(tree!.root, 'Send message')).toHaveLength(1)

  // Tapping the mic claims dictation for this composer even when its field was not focused.
  act(() => {
    micButton[0]?.props.onPress()
  })
  expect(onMicPress).toHaveBeenCalledTimes(1)
  const firstTarget = captureMobileNativeChatTextDestination()
  expect(firstTarget).toBeDefined()
  act(() => {
    firstTarget?.insert('first dictated part')
  })
  expect(latestDraft).toBe('> Quoted line\n\nfirst dictated part')
  expect(carets).toEqual(['> Quoted line\n\nfirst dictated part'.length])
  expect(onSend).not.toHaveBeenCalled()
  expect(buttonsByLabel(tree!.root, 'Dictate')).toHaveLength(1)
  expect(buttonsByLabel(tree!.root, 'Send message')).toHaveLength(1)

  // A second dictation segment appends cleanly after the first with a space using the updated caret.
  const secondTarget = captureMobileNativeChatTextDestination()
  act(() => {
    secondTarget?.insert('and second part')
  })
  expect(latestDraft).toBe('> Quoted line\n\nfirst dictated part and second part')
  expect(onSend).not.toHaveBeenCalled()

  // Capturing a third dictation and cancelling/failing before insert leaves the existing draft untouched.
  const cancelledTarget = captureMobileNativeChatTextDestination()
  expect(cancelledTarget).toBeDefined()
  expect(latestDraft).toBe('> Quoted line\n\nfirst dictated part and second part')
  expect(buttonsByLabel(tree!.root, 'Dictate')).toHaveLength(1)
  expect(buttonsByLabel(tree!.root, 'Send message')).toHaveLength(1)
})
