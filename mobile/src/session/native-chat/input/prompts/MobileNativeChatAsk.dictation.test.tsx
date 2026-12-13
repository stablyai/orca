import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  captureMobileNativeChatTextDestination,
  focusMobileNativeChatTextDestination,
  isMobileNativeChatAskScope
} from '../../composer/drafts/mobile-native-chat-text-destinations'
import { MobileQueuedMessageComposerContext } from '../queued-messages/mobile-queued-message-composer-context'
import { MobileNativeChatAsk } from './MobileNativeChatAsk'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native', () => ({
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
  MessageCircleQuestion: 'MessageCircleQuestion',
  X: 'X'
}))
vi.mock('../../transcript/message-content/MobileNativeChatQuestionText', () => ({
  MobileNativeChatQuestionText: 'Text'
}))
vi.mock('../../../../components/composer-input/MessageBox', () => ({ MessageBox: 'MessageBox' }))
vi.mock('../session-options/MobileNativeChatOptionPreviewSheet', () => ({
  MobileNativeChatOptionPreviewSheet: 'OptionPreviewSheet'
}))
vi.mock('../../composer/dictation/MobileNativeChatComposerMic', () => ({
  MobileNativeChatComposerMic: 'Mic'
}))

let tree: ReactTestRenderer

const sessionMic = {
  agent: null,
  structured: null,
  filePaths: [],
  onNeedFiles: undefined,
  onError: () => {},
  onMicPress: () => {},
  micActive: false,
  micStarting: false,
  micProcessing: false,
  dictationMode: undefined,
  onMicPressIn: () => {},
  onMicPressOut: () => {}
}

afterEach(() => {
  act(() => tree.unmount())
})

it('lands dictated words in the Other field, not the composer', () => {
  act(() => {
    tree = create(
      createElement(
        MobileQueuedMessageComposerContext.Provider,
        { value: sessionMic },
        createElement(MobileNativeChatAsk, {
          prompt: {
            questions: [{ question: 'Why?', header: 'Why', multiSelect: false, options: [] }]
          },
          onAnswer: async () => true
        })
      )
    )
  })
  const field = () => tree.root.find((node: { type: unknown }) => node.type === 'MessageBox')
  const scope: string = field().props.trailing.props.targetScope
  expect(isMobileNativeChatAskScope(scope)).toBe(true)

  // The mic claims its target scope when it starts from an unfocused field.
  focusMobileNativeChatTextDestination(scope)
  const destination = captureMobileNativeChatTextDestination()
  expect(destination?.scope).toBe(scope)
  act(() => {
    destination?.insert('because it is faster')
  })
  expect(field().props.value).toBe('because it is faster')
})
