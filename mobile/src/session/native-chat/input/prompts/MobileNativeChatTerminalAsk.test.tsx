import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'

const getImageSize = vi.hoisted(() => vi.fn())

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
// Remote images and buttons move on Reanimated, which this renderer can't load.
vi.mock('../../../../components/motion/ImageFadeIn', () => ({ ImageFadeIn: () => null }))
vi.mock('../../../../components/motion/ControlSwap', () => ({
  ControlSwap: 'ControlSwap',
  SwapFace: 'SwapFace'
}))
vi.mock('../../../../files/media/presentation/MobileImageViewer', () => ({
  MobileImageViewer: 'MobileImageViewer'
}))
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }))
vi.mock('expo-haptics', () => ({ impactAsync: vi.fn(), ImpactFeedbackStyle: { Light: 'light' } }))

vi.mock('react-native', () => ({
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
            '| Screenshot |',
            '| --- |',
            '| ![table-pixel](https://tracker.example/table.png) |',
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
