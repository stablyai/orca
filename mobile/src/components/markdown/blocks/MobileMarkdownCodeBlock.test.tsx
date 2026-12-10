import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Appearance: {
    getColorScheme: () => 'dark',
    addChangeListener: () => ({ remove: () => undefined })
  },
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { hairlineWidth: 0.5, create: (x: unknown) => x },
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  TextWrap: 'TextWrap'
}))
vi.mock('../../code-presentation/MobileSourceCopyButton', () => ({
  MobileSourceCopyButton: 'MobileSourceCopyButton',
  paddedIconButton: {}
}))

import { MobileNativeChatMarkdownRowKeyContext } from '../../../session/native-chat/transcript/viewport/mobile-native-chat-disclosure-store'
import { stylesSheet } from '../mobile-markdown-styles'
import { MobileMarkdownCodeBlock } from './MobileMarkdownCodeBlock'

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function flattenStyle(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.map(flattenStyle))
  }
  return style && typeof style === 'object' ? Object.assign({}, style) : {}
}

describe('MobileMarkdownCodeBlock wrap layout (#63344)', () => {
  it('constrains wrapped code lines in stylesSheet to prevent right-edge overflow', () => {
    const styles = stylesSheet.resolve('dark')
    expect(styles.codeBody).toMatchObject({ flexDirection: 'row', minWidth: 0 })
    expect(styles.codeLinesWrappedBox).toMatchObject({ flex: 1, flexShrink: 1, minWidth: 0 })
    expect(styles.codeLinesWrapped).toMatchObject({ flexShrink: 1, minWidth: 0 })
  })

  it('wraps long prose and unbreakable paths inside a bounded container when Wrap is toggled on, while keeping horizontal ScrollView when off', () => {
    const longPlainCode =
      'This is a very long plain-text sentence inside a fenced code block that should wrap cleanly inside the card width.\n' +
      '/Users/example/workspace/mobile/src/components/markdown/blocks/very_long_unbreakable_file_path_without_spaces.tsx'

    act(() => {
      renderer = create(
        <MobileNativeChatMarkdownRowKeyContext.Provider value="row-1">
          <MobileMarkdownCodeBlock
            code={longPlainCode}
            language={undefined}
            codeText={{ fontSize: 11, lineHeight: 16 }}
            textScale={1}
            sourceLine={10}
          />
        </MobileNativeChatMarkdownRowKeyContext.Provider>
      )
    })

    const root = renderer!.root
    const scrollBefore = root.findAll((node) => node.type === 'ScrollView')
    expect(scrollBefore).toHaveLength(1)
    expect(scrollBefore[0].props.horizontal).toBe(true)

    const wrapButton = root.findByProps({ accessibilityRole: 'button' })
    expect(wrapButton.props.accessibilityState).toEqual({ selected: false })

    act(() => {
      wrapButton.props.onPress()
    })

    expect(root.findAll((node) => node.type === 'ScrollView')).toHaveLength(0)
    const styles = stylesSheet.resolve('dark')
    const wrappedBox = root
      .findAll((node) => node.type === 'View')
      .find((node) => node.props.style === styles.codeLinesWrappedBox)
    expect(wrappedBox).toBeDefined()

    const codeTextNode = wrappedBox!.find((node) => node.type === 'Text')
    expect(flattenStyle(codeTextNode.props.style)).toMatchObject({
      flexShrink: 1,
      minWidth: 0
    })

    const unwrapButton = root.findByProps({ accessibilityRole: 'button' })
    expect(unwrapButton.props.accessibilityState).toEqual({ selected: true })

    act(() => {
      unwrapButton.props.onPress()
    })
    expect(root.findAll((node) => node.type === 'ScrollView')).toHaveLength(1)
  })
})
