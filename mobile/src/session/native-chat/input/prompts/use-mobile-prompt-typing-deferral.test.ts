import { createElement, useState, type RefObject } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { TextInputInstance } from 'react-native'
import { setMobileComposerFocused } from '../../composer/drafts/mobile-native-chat-draft-inputs'
import {
  closeMobileNativeChatTabDraft,
  editMobileNativeChatDraft
} from '../../composer/drafts/mobile-native-chat-draft-store'
import { useMobileNativeChatPromptSlot } from './use-mobile-native-chat-prompt-slot'
import { useMobilePromptTypingDeferral } from './use-mobile-prompt-typing-deferral'
import type { MobileChatQuestion } from './mobile-native-chat-question'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import { MobileBotGroupApprovalDock } from '../../../../bots/MobileBotGroupApprovalDock'
import { MobileNativeChatPromptCard } from './MobileNativeChatPromptCard'

const reducedMotionState = { enabled: false }
const animatedTimingCalls: { finish: () => void }[] = []

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('../../../../platform/accessibility/use-reduced-motion', () => ({
  useReducedMotionEnabled: () => reducedMotionState.enabled
}))
vi.mock('../../../../components/sheets/ActionSheetModal', () => ({
  ActionSheetModal: 'ActionSheetModal'
}))
vi.mock('../../lower-region/mobile-native-chat-lower-region-context', () => ({
  useMobileNativeChatLowerRegion: () => false,
  useMobileNativeChatLowerGeometry: () => ({ allocationHeight: null })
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
    Animated: {
      Value: AnimatedValue,
      View: 'AnimatedView',
      timing: (value: AnimatedValue, config: { toValue: number }) => ({
        start: (cb?: (result: { finished: boolean }) => void) => {
          animatedTimingCalls.push({
            finish: () => {
              value.setValue(config.toValue)
              cb?.({ finished: true })
            }
          })
        }
      })
    },
    Easing: { bezier: () => (t: number) => t },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
    Pressable: 'Pressable',
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: 'Text',
    View: 'View'
  }
})
// The design-system primitives wrap react-native through react-native-css; route them to the stubs above.
vi.mock('react-native-css/components/ActivityIndicator', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ActivityIndicator: reactNative.ActivityIndicator ?? 'ActivityIndicator' }
})
vi.mock('react-native-css/components/Image', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Image: reactNative.Image ?? 'Image' }
})
vi.mock('react-native-css/components/KeyboardAvoidingView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { KeyboardAvoidingView: reactNative.KeyboardAvoidingView ?? 'KeyboardAvoidingView' }
})
vi.mock('react-native-css/components/Pressable', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Pressable: reactNative.Pressable ?? 'Pressable' }
})
vi.mock('react-native-css/components/ScrollView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ScrollView: reactNative.ScrollView ?? 'ScrollView' }
})
vi.mock('react-native-css/components/Text', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Text: reactNative.Text ?? 'Text' }
})
vi.mock('react-native-css/components/TextInput', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { TextInput: reactNative.TextInput ?? 'TextInput' }
})
vi.mock('react-native-css/components/View', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { View: reactNative.View ?? 'View' }
})
vi.mock('react-native-css', () => ({ styled: (component: unknown) => component }))
vi.mock('../../../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))
vi.mock('lucide-react-native', () => ({ ChevronUp: 'ChevronUp', Timer: 'Timer' }))
vi.mock('./MobileNativeChatAsk', () => ({ MobileNativeChatAsk: 'AskCard' }))
vi.mock('./MobileNativeChatPermission', () => ({ MobileNativeChatPermission: 'PermissionCard' }))
vi.mock('./MobileNativeChatQuestion', () => ({ MobileNativeChatQuestion: 'QuestionCard' }))
vi.mock('./MobileNativeChatTerminalAsk', () => ({
  MobileNativeChatTerminalAsk: 'TerminalAskCard'
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  if (tree) {
    const mounted = tree
    act(() => mounted.unmount())
    tree = null
  }
  setMobileComposerFocused('scope-1', false)
  closeMobileNativeChatTabDraft('draft-1')
  reducedMotionState.enabled = false
  animatedTimingCalls.length = 0
})

it('defers on the exact render a prompt arrives while composing, expands on demand, and resets for the next prompt', () => {
  const snapshots: boolean[] = []
  let latest = { deferred: false, expand: () => {}, expandPrompt: (_id: string) => {} }
  function Harness({ promptId, active }: { promptId: string | null; active: boolean }) {
    latest = useMobilePromptTypingDeferral(promptId, active)
    snapshots.push(latest.deferred)
    return null
  }
  act(() => {
    tree = create(createElement(Harness, { promptId: null, active: true }))
  })
  expect(latest.deferred).toBe(false)

  snapshots.length = 0
  act(() => tree!.update(createElement(Harness, { promptId: 'q1', active: true })))
  expect(snapshots).not.toContain(false)
  expect(latest.deferred).toBe(true)

  const staleExpand = latest.expand
  act(() => latest.expand())
  expect(latest.deferred).toBe(false)
  act(() => tree!.update(createElement(Harness, { promptId: 'q1', active: true })))
  expect(latest.deferred).toBe(false)

  act(() => tree!.update(createElement(Harness, { promptId: null, active: false })))
  act(() => tree!.update(createElement(Harness, { promptId: 'q2', active: false })))
  expect(latest.deferred).toBe(false)

  act(() => tree!.update(createElement(Harness, { promptId: 'q2', active: true })))
  expect(latest.deferred).toBe(false)
  snapshots.length = 0
  act(() => tree!.update(createElement(Harness, { promptId: 'q3', active: true })))
  expect(snapshots).not.toContain(false)
  expect(latest.deferred).toBe(true)
  // A stale expand from q1 must not corrupt q3's deferral state.
  act(() => staleExpand())
  expect(latest.deferred).toBe(true)
})

it('defers while typing with zero keystroke rerenders, clears focus on expand, and opens idle prompts immediately', () => {
  const blur = vi.fn()
  const inputRef: RefObject<Pick<TextInputInstance, 'blur'> | null> = { current: { blur } }
  const question: MobileChatQuestion = {
    question: 'Which database should we use?',
    prompt: { itemId: 'item-1', expectedRevision: 1 },
    questions: []
  }
  const permission: MobileChatPermission = {
    title: 'Run bash command?',
    prompt: { itemId: 'perm-1', expectedRevision: 1 },
    options: [{ label: 'Allow', send: 'allow' }]
  }
  let renders = 0
  let slot!: ReturnType<typeof useMobileNativeChatPromptSlot>
  function Harness({ q, p }: { q?: MobileChatQuestion | null; p?: MobileChatPermission | null }) {
    renders += 1
    slot = useMobileNativeChatPromptSlot(
      {
        sendSurfaceId: 'surface-1',
        composerScopeKey: 'scope-1',
        draftKey: 'draft-1',
        hasAttachments: false
      },
      { askRequiresTerminal: false, question: q, permission: p },
      {},
      inputRef
    )
    return null
  }

  act(() => {
    tree = create(createElement(Harness, {}))
  })
  act(() => {
    setMobileComposerFocused('scope-1', true)
    editMobileNativeChatDraft('draft-1', 'h')
  })
  const afterFirstChar = renders
  act(() => {
    editMobileNativeChatDraft('draft-1', 'he')
    editMobileNativeChatDraft('draft-1', 'hello world')
  })
  expect(renders).toBe(afterFirstChar)

  act(() => tree!.update(createElement(Harness, { q: question })))
  expect(slot.promptShown).toBe(false)
  expect(slot.promptDeferred).toBe(true)
  expect(slot.promptOwnsInput).toBe(false)
  expect(slot.collapsed?.title).toBe('Which database should we use?')
  expect(slot.collapsed?.holdsInput).toBeUndefined()
  expect(blur).not.toHaveBeenCalled()

  // Expanding clears focus even if hiding the composer drops native/web onBlur.
  act(() => slot.collapsed!.expand())
  expect(slot.promptShown).toBe(true)
  expect(slot.promptDeferred).toBe(false)
  expect(slot.promptOwnsInput).toBe(true)
  expect(slot.collapsed).toBeNull()
  expect(blur).toHaveBeenCalledTimes(1)

  // A revision bump on the same durable itemId keeps the expanded card open despite the kept draft.
  act(() =>
    tree!.update(
      createElement(Harness, {
        q: { ...question, prompt: { itemId: 'item-1', expectedRevision: 2 } }
      })
    )
  )
  expect(slot.promptShown).toBe(true)

  // Once the draft clears (with no synthetic onBlur called), the next approval opens immediately.
  act(() => {
    editMobileNativeChatDraft('draft-1', '')
    tree!.update(createElement(Harness, {}))
  })
  act(() => tree!.update(createElement(Harness, { p: permission })))
  expect(slot.promptShown).toBe(true)
  expect(slot.promptDeferred).toBe(false)
  expect(slot.promptOwnsInput).toBe(true)
  expect(slot.collapsed).toBeNull()
})

it('opens a saved collapsed prompt on a single tap even when a nonempty draft is present', () => {
  editMobileNativeChatDraft('draft-1', 'unsent draft')
  const question: MobileChatQuestion = {
    question: 'Deploy now?',
    prompt: { itemId: 'item-saved', expectedRevision: 1 },
    questions: []
  }
  let slot!: ReturnType<typeof useMobileNativeChatPromptSlot>
  function Harness() {
    const [savedCollapsed, setSavedCollapsed] = useState(true)
    slot = useMobileNativeChatPromptSlot(
      {
        sendSurfaceId: 'surface-1',
        composerScopeKey: 'scope-1',
        draftKey: 'draft-1',
        hasAttachments: false
      },
      {
        askRequiresTerminal: false,
        question,
        collapsedPrompt: savedCollapsed
          ? { title: 'Deploy now?', expand: () => setSavedCollapsed(false) }
          : null
      },
      {},
      undefined
    )
    return null
  }
  act(() => {
    tree = create(createElement(Harness))
  })
  expect(slot.promptShown).toBe(false)
  expect(slot.promptDeferred).toBe(false)
  act(() => slot.collapsed!.expand())
  expect(slot.promptShown).toBe(true)
  expect(slot.collapsed).toBeNull()
})

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

it('defers group room prompts while a photo attachment or dictation is active with an unfocused empty composer', () => {
  const group = { members: [{ botId: 'b1', sessionId: 's1' }] }
  const sessions = new Map([
    [
      's1',
      {
        permission: null,
        question: {
          question: 'Pick a branch?',
          questions: []
        },
        respondPermission: async () => true,
        respondQuestion: async () => true,
        cancelPrompt: async () => true
      }
    ]
  ])
  act(() => {
    tree = create(
      createElement(MobileBotGroupApprovalDock, {
        group,
        bots: [],
        sessions,
        composer: {
          draftKey: 'draft-1',
          photos: { images: [{ id: 'img1' }], uploading: false },
          mic: {}
        }
      })
    )
  })
  expect(
    tree!.root.findAll((node) => node.props.testID === 'native-chat-prompt-strip')
  ).toHaveLength(1)
  expect(tree!.root.findAll((node) => isHost(node, 'QuestionCard'))).toHaveLength(0)

  act(() => {
    tree!.unmount()
    tree = create(
      createElement(MobileBotGroupApprovalDock, {
        group,
        bots: [],
        sessions,
        composer: {
          draftKey: 'draft-1',
          photos: { images: [], uploading: false },
          mic: { micActive: true }
        }
      })
    )
  })
  expect(
    tree!.root.findAll((node) => node.props.testID === 'native-chat-prompt-strip')
  ).toHaveLength(1)
  expect(tree!.root.findAll((node) => isHost(node, 'QuestionCard'))).toHaveLength(0)
})

it('keeps a completed prompt card visible and does not restart arrival when reduced motion resolves later', () => {
  const permission: MobileChatPermission = {
    title: 'Allow bash?',
    options: [{ label: 'Allow', send: 'allow' }]
  }
  act(() => {
    tree = create(createElement(MobileNativeChatPromptCard, { permission }))
  })
  const slotView = tree!.root.find((node) => typeof node.props.onLayout === 'function')
  act(() => {
    slotView.props.onLayout({ nativeEvent: { layout: { height: 220 } } })
  })
  expect(animatedTimingCalls).toHaveLength(1)
  expect(tree!.root.find((node) => isHost(node, 'AnimatedView')).props.pointerEvents).toBe('none')
  act(() => animatedTimingCalls[0]!.finish())
  expect(tree!.root.find((node) => isHost(node, 'AnimatedView')).props.pointerEvents).toBe('auto')

  reducedMotionState.enabled = true
  act(() => {
    tree!.update(createElement(MobileNativeChatPromptCard, { permission }))
  })
  expect(animatedTimingCalls).toHaveLength(1)
  expect(tree!.root.find((node) => isHost(node, 'AnimatedView')).props.pointerEvents).toBe('auto')
})

it('re-arms the arrival tap guard on back-to-back structured prompt replacement, but not on a revision bump', () => {
  const first: MobileChatPermission = {
    title: 'Allow read?',
    prompt: { itemId: 'p1', expectedRevision: 1 },
    options: [{ label: 'Allow', send: 'allow' }]
  }
  const second: MobileChatPermission = {
    title: 'Allow write?',
    prompt: { itemId: 'p2', expectedRevision: 1 },
    options: [{ label: 'Allow', send: 'allow' }]
  }
  act(() => {
    tree = create(createElement(MobileNativeChatPromptCard, { permission: first }))
  })
  const slotView = tree!.root.find((node) => typeof node.props.onLayout === 'function')
  act(() => {
    slotView.props.onLayout({ nativeEvent: { layout: { height: 220 } } })
  })
  act(() => animatedTimingCalls[0]!.finish())
  expect(tree!.root.find((node) => isHost(node, 'AnimatedView')).props.pointerEvents).toBe('auto')

  // Revision bump on the same durable itemId keeps the card settled and interactive.
  act(() => {
    tree!.update(
      createElement(MobileNativeChatPromptCard, {
        permission: { ...first, prompt: { itemId: 'p1', expectedRevision: 2 } }
      })
    )
  })
  expect(animatedTimingCalls).toHaveLength(1)
  expect(tree!.root.find((node) => isHost(node, 'AnimatedView')).props.pointerEvents).toBe('auto')

  // Back-to-back replacement by a different structured prompt immediately re-arms the tap guard.
  act(() => {
    tree!.update(createElement(MobileNativeChatPromptCard, { permission: second }))
  })
  expect(animatedTimingCalls).toHaveLength(2)
  expect(tree!.root.find((node) => isHost(node, 'AnimatedView')).props.pointerEvents).toBe('none')
  act(() => animatedTimingCalls[1]!.finish())
  expect(tree!.root.find((node) => isHost(node, 'AnimatedView')).props.pointerEvents).toBe('auto')
})
