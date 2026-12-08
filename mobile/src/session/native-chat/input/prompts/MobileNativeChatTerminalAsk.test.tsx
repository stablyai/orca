import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'

const getImageSize = vi.hoisted(() => vi.fn())

vi.mock('../../../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))

vi.mock('lucide-react-native', () => ({
  AlertTriangle: 'AlertTriangle',
  Check: 'Check',
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  Copy: 'Copy',
  Info: 'Info',
  Lightbulb: 'Lightbulb',
  MessageSquareWarning: 'MessageSquareWarning',
  OctagonAlert: 'OctagonAlert',
  Square: 'Square',
  SquareCheck: 'SquareCheck',
  TextWrap: 'TextWrap'
}))

vi.mock('../../../../components/mermaid/MermaidDiagram', () => ({
  MermaidDiagram: 'MermaidDiagram'
}))
// Remote images fade in on Reanimated, which this renderer can't load.
vi.mock('../../../../components/motion/ImageFadeIn', () => ({ ImageFadeIn: () => null }))
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }))
vi.mock('expo-haptics', () => ({ impactAsync: vi.fn(), ImpactFeedbackStyle: { Light: 'light' } }))

vi.mock('../../../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => false,
  useReducedMotionEnabled: () => false
}))
vi.mock('../../../../components/motion/use-working-motion', () => ({
  useWorkingRingRotation: () => ({ ref: undefined, style: undefined })
}))
vi.mock('react-native', () => ({
  Animated: { View: 'AnimatedView' },
  Image: Object.assign('Image', { getSize: getImageSize }),
  Linking: { openURL: vi.fn() },
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios ?? map.default },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: {
    create: <T,>(styles: T): T => styles,
    hairlineWidth: 1,
    flatten: (s: unknown) => s
  },
  Text: 'Text',
  View: 'View'
}))

vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

import { MobileNativeChatTerminalAsk } from './MobileNativeChatTerminalAsk'

vi.mock('../../../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))
// react-native-css can't load under Node; the className primitives draw as plain host elements.
vi.mock('../../../../ui/primitives', async () => {
  const { createElement } = await import('react')
  const host =
    (name: string) =>
    ({ children, ...props }: { children?: unknown }) =>
      createElement(
        name,
        props,
        typeof children === 'function' ? children({ pressed: false }) : children
      )
  return {
    View: host('View'),
    Text: host('Text'),
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Image: host('Image'),
    TextInput: host('TextInput'),
    ActivityIndicator: host('ActivityIndicator'),
    MotionSurface: host('View'),
    styled: (component: unknown) => component,
    cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ')
  }
})

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  getImageSize.mockReset()
})

describe('MobileNativeChatTerminalAsk', () => {
  it('does not auto-load external Markdown images, HTML images, or carousels', () => {
    const prompt: AskPrompt = {
      questions: [
        {
          question: [
            'Check ![pixel](https://tracker.example/p.png) and <img src="https://tracker.example/h.png" alt="html-pixel" />',
            '',
            '```carousel',
            '![slide](https://tracker.example/s.png)',
            '```'
          ].join('\n'),
          multiSelect: false,
          options: [{ label: 'Continue' }]
        }
      ]
    }

    act(() => {
      renderer = create(
        <MobileNativeChatTerminalAsk prompt={prompt} onAnswerInTerminal={() => {}} />
      )
    })

    expect(getImageSize).not.toHaveBeenCalled()
    expect(renderer!.root.findAll((node) => String(node.type) === 'Image')).toHaveLength(0)
  })
})
