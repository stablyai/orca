import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileBotItemVisual } from './MobileBotItemVisual'

const readMock = vi.fn()
const resolvePathMock = vi.fn()

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
}))
vi.mock('lucide-react-native', () => ({ BarChart3: 'BarChart3' }))
vi.mock('../../files/attachments/mobile-chat-attachment-read', () => ({
  createMobileChatAttachmentReader: () => ({ read: vi.fn() })
}))
vi.mock('../../../../src/shared/native-chat/visuals/native-chat-visual-attachment', () => ({
  readNativeChatVisualAttachment: (...args: unknown[]) => readMock(...args),
  resolveNativeChatVisualAttachmentPath: (...args: unknown[]) => resolvePathMock(...args)
}))
vi.mock('../../session/native-chat/visual/MobileNativeChatVisual', () => ({
  MobileNativeChatVisual: 'SessionVisual',
  MobileNativeChatVisualView: 'VisualView'
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => ({
    textMuted: '#888',
    textPrimary: '#111',
    borderSubtle: '#ccc',
    bgRaised: '#fff'
  })
}))
vi.mock('../../theme/themed-styles', () => ({
  themedStyleSheet: (fn: (colors: Record<string, string>) => unknown) => fn({}),
  useThemedStyles: (styles: unknown) => styles
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  if (tree) {
    act(() => tree!.unmount())
  }
  tree = null
  readMock.mockReset()
  resolvePathMock.mockReset()
})

it('clears previous attachment HTML immediately when source path changes for the same file', async () => {
  resolvePathMock.mockImplementation((files: string[]) => files[0] ?? null)
  const docP = {
    path: '/attachments/p/chart.html',
    html: '<p>old-report</p>',
    revision: 'rev-p',
    hasLocalImages: false
  }
  let resolveQ: (value: unknown) => void = () => {}
  readMock
    .mockResolvedValueOnce({ ok: true, document: docP })
    .mockImplementationOnce(() => new Promise((resolve) => (resolveQ = resolve)))

  const client = {} as never
  const directive = { file: 'chart.html', title: 'Chart' }

  await act(async () => {
    tree = create(
      createElement(MobileBotItemVisual, {
        directive,
        source: { client, sessionId: null, files: ['/attachments/p/chart.html'] }
      })
    )
  })
  const view = () => tree!.root.find((node) => node.type === 'VisualView')
  expect(view().props.state).toEqual({
    kind: 'ready',
    html: '<p>old-report</p>',
    revision: 'rev-p',
    hasLocalImages: false
  })

  await act(async () => {
    tree!.update(
      createElement(MobileBotItemVisual, {
        directive,
        source: { client, sessionId: null, files: ['/attachments/q/chart.html'] }
      })
    )
  })
  expect(view().props.state).toEqual({ kind: 'loading' })

  await act(async () => {
    resolveQ({
      ok: true,
      document: {
        path: '/attachments/q/chart.html',
        html: '<p>new-report</p>',
        revision: 'rev-q',
        hasLocalImages: false
      }
    })
  })
  expect(view().props.state).toEqual({
    kind: 'ready',
    html: '<p>new-report</p>',
    revision: 'rev-q',
    hasLocalImages: false
  })

  await act(async () => {
    tree!.update(
      createElement(MobileBotItemVisual, {
        directive,
        source: { client, sessionId: null, files: ['/attachments/p/chart.html'] }
      })
    )
  })
  expect(view().props.state).toEqual({
    kind: 'ready',
    html: '<p>old-report</p>',
    revision: 'rev-p',
    hasLocalImages: false
  })
  expect(readMock).toHaveBeenCalledTimes(2)
})
