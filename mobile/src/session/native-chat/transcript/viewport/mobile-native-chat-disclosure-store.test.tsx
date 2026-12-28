import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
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
vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  Copy: 'Copy',
  TextWrap: 'TextWrap'
}))
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }))
vi.mock('expo-haptics', () => ({ impactAsync: vi.fn(), ImpactFeedbackStyle: { Light: 'light' } }))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

import { MobileMarkdownCodeBlock } from '../../../../components/markdown/blocks/MobileMarkdownCodeBlock'
import {
  MAX_DISCLOSURES,
  MobileChatCodeWrapsContext,
  MobileNativeChatDisclosureContext,
  MobileNativeChatMarkdownRowKeyContext,
  useMobileNativeChatDisclosures,
  type MobileNativeChatDisclosureStore
} from './mobile-native-chat-disclosure-store'

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function findWrapButton(root: ReactTestInstance): ReactTestInstance {
  const buttons = root.findAll(
    (node) =>
      String(node.type) === 'Pressable' &&
      (node.props.accessibilityLabel === 'Disable line wrap' ||
        node.props.accessibilityLabel === 'Wrap lines')
  )
  expect(buttons).toHaveLength(1)
  return buttons[0]!
}

function mountStoreWithBlock(rowKey = 'reply-1:text:0') {
  let store!: MobileNativeChatDisclosureStore
  function Harness() {
    store = useMobileNativeChatDisclosures('chat-scope-1')
    return (
      <MobileChatCodeWrapsContext value>
        <MobileNativeChatDisclosureContext.Provider value={store}>
          <MobileNativeChatMarkdownRowKeyContext.Provider value={rowKey}>
            <MobileMarkdownCodeBlock
              code="const line = 'long'"
              language="ts"
              codeText={{ fontSize: 11, lineHeight: 16 }}
              textScale={1}
              sourceLine={1}
              fadeColor="transparent"
            />
          </MobileNativeChatMarkdownRowKeyContext.Provider>
        </MobileNativeChatDisclosureContext.Provider>
      </MobileChatCodeWrapsContext>
    )
  }
  act(() => {
    renderer = create(<Harness />)
  })
  return { getStore: () => store }
}

describe('mobile-native-chat-disclosure-store code-wrap isolation', () => {
  it('notifies only the pressed block, skips roots.forget for wrap false writes, and keeps non-wrap close cleanup', () => {
    const { getStore } = mountStoreWithBlock()
    const store = getStore()
    const forgetSpy = vi.spyOn(store.roots, 'forget')

    const ownedScroll = { top: 180, followsEnd: false }
    store.runScroll.set('run:tool-1', ownedScroll)
    const toolListener = vi.fn()
    const wrapListener = vi.fn()
    const unsubTool = store.subscribeKey!('run:tool-1', toolListener)
    const unsubWrap = store.subscribeKey!('code-wrap:reply-1:text:0:1', wrapListener)

    expect(findWrapButton(renderer!.root).props.accessibilityLabel).toBe('Disable line wrap')

    // First wrap toggle (default true -> false) skips roots.forget and notifies only wrap key.
    act(() => findWrapButton(renderer!.root).props.onPress())
    expect(findWrapButton(renderer!.root).props.accessibilityLabel).toBe('Wrap lines')
    expect(store.read('code-wrap:reply-1:text:0:1')).toBe(false)
    expect(forgetSpy).toHaveBeenCalledTimes(0)
    expect(wrapListener).toHaveBeenCalledTimes(1)
    expect(toolListener).toHaveBeenCalledTimes(0)
    expect(store.runScroll.get('run:tool-1')).toBe(ownedScroll)

    // Repeated false wrap write skips roots.forget and stays silent.
    act(() => store.write('code-wrap:reply-1:text:0:1', false))
    expect(forgetSpy).toHaveBeenCalledTimes(0)
    expect(wrapListener).toHaveBeenCalledTimes(1)

    // Toggle back on (false -> true), then repeated true stays silent.
    act(() => findWrapButton(renderer!.root).props.onPress())
    expect(findWrapButton(renderer!.root).props.accessibilityLabel).toBe('Disable line wrap')
    expect(wrapListener).toHaveBeenCalledTimes(2)
    act(() => store.write('code-wrap:reply-1:text:0:1', true))
    expect(wrapListener).toHaveBeenCalledTimes(2)
    expect(forgetSpy).toHaveBeenCalledTimes(0)

    // Non-wrap close still calls roots.forget before equality check, including on repeated false.
    act(() => store.write('run:tool-1', false))
    expect(forgetSpy).toHaveBeenCalledTimes(1)
    expect(forgetSpy).toHaveBeenLastCalledWith('run:tool-1')
    expect(store.runScroll.has('run:tool-1')).toBe(false)
    expect(toolListener).toHaveBeenCalledTimes(1)

    store.runScroll.set('run:tool-1', { top: 40, followsEnd: false })
    act(() => store.write('run:tool-1', false))
    expect(forgetSpy).toHaveBeenCalledTimes(2)
    expect(store.runScroll.has('run:tool-1')).toBe(false)
    expect(toolListener).toHaveBeenCalledTimes(1)

    unsubTool()
    unsubWrap()
    forgetSpy.mockRestore()
  })

  it('handles mixed wrap and non-wrap evictions at 512 entries and silences unsubscribed listeners', () => {
    const { getStore } = mountStoreWithBlock()
    const store = getStore()
    const forgetSpy = vi.spyOn(store.roots, 'forget')
    const scrollPos = { top: 90, followsEnd: false }
    store.runScroll.set('run:oldest-tool', scrollPos)

    act(() => {
      store.write('code-wrap:oldest:1', false)
      store.write('run:oldest-tool', true)
      for (let i = 2; i < MAX_DISCLOSURES; i += 1) {
        store.write(`filler:${i}`, false)
      }
    })
    forgetSpy.mockClear()

    const evictedWrapListener = vi.fn()
    const evictedToolListener = vi.fn()
    const unsubWrap = store.subscribeKey!('code-wrap:oldest:1', evictedWrapListener)
    const unsubTool = store.subscribeKey!('run:oldest-tool', evictedToolListener)

    // Evict oldest wrap entry via wrap write: notifies evicted wrap key only, no roots.forget.
    act(() => store.write('code-wrap:new-a:1', false))
    expect(store.read('code-wrap:oldest:1')).toBeUndefined()
    expect(evictedWrapListener).toHaveBeenCalledTimes(1)
    expect(evictedToolListener).toHaveBeenCalledTimes(0)
    expect(forgetSpy).toHaveBeenCalledTimes(0)

    // Evict oldest non-wrap entry via wrap write: notifies evicted non-wrap key, no synthetic close.
    act(() => store.write('code-wrap:new-b:1', false))
    expect(store.read('run:oldest-tool')).toBeUndefined()
    expect(evictedToolListener).toHaveBeenCalledTimes(1)
    expect(forgetSpy).toHaveBeenCalledTimes(0)
    expect(store.runScroll.get('run:oldest-tool')).toBe(scrollPos)

    // Unsubscribe and unmount: writes reach no removed listener.
    unsubWrap()
    unsubTool()
    act(() => renderer?.unmount())
    renderer = null

    act(() => {
      store.write('code-wrap:oldest:1', true)
      store.write('run:oldest-tool', false)
    })
    expect(evictedWrapListener).toHaveBeenCalledTimes(1)
    expect(evictedToolListener).toHaveBeenCalledTimes(1)
    forgetSpy.mockRestore()
  })
})
