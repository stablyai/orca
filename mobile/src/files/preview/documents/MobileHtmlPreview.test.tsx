import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileHtmlPreview, MobileHtmlPreviewFullScreenButton } from './MobileHtmlPreview'

const linkGrant = vi.hoisted(() => ({ open: true }))

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Modal: 'Modal',
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  ChevronLeft: 'ChevronLeft',
  Maximize2: 'Maximize2',
  Minimize2: 'Minimize2'
}))
vi.mock('../../../components/nav-bar/NavBarButton', () => ({ NavBarButton: 'NavBarButton' }))
vi.mock('../../../layout/side-safe-area', () => ({
  useWindowSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}))
vi.mock('../../../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('../../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => false
}))
vi.mock('../../../theme/themed-styles', () => ({
  themedStyleSheet: (factory: (colors: Record<string, string>) => unknown) => factory,
  useThemedStyles: (factory: (colors: Record<string, string>) => unknown) => factory({})
}))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('./use-html-preview-link-grant', () => ({
  useHtmlPreviewLinkGrant: () => linkGrant.open
}))
// DOMParser is browser-only; the rewrite has its own tests, this suite only checks the frame's fence.
vi.mock('./html-preview-inert-links', () => ({
  htmlPreviewWithInertLinks: (html: string) => html
}))

const SCRIPTED_ATTACHMENT =
  '<!doctype html><title>t</title><p id="out">static</p>' +
  '<script>document.getElementById("out").textContent = "script ran"</script>'

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

function renderFrames(fullScreen: boolean): Record<string, unknown>[] {
  let rendered: ReactTestRenderer | undefined
  act(() => {
    rendered = create(
      fullScreen
        ? createElement(MobileHtmlPreviewFullScreenButton, {
            html: SCRIPTED_ATTACHMENT,
            title: 'report.html'
          })
        : createElement(MobileHtmlPreview, {
            html: SCRIPTED_ATTACHMENT,
            mode: 'preview',
            renderSource: () => null
          })
    )
  })
  renderer = rendered
  if (fullScreen) {
    const [open] = rendered?.root.findAll((node) => node.type === 'NavBarButton') ?? []
    act(() => open?.props.onPress())
  }
  return rendered?.root.findAll((node) => node.type === 'iframe').map((node) => node.props) ?? []
}

describe('MobileHtmlPreview frame', () => {
  it.each([
    [true, false],
    [false, false],
    [true, true],
    [false, true]
  ])(
    'never grants scripts, same-origin, forms or popups to the document (links open: %s, full screen: %s)',
    (open, fullScreen) => {
      linkGrant.open = open
      const frames = renderFrames(fullScreen)
      expect(frames).toHaveLength(1)
      for (const frame of frames) {
        expect(frame.srcDoc).toBe(SCRIPTED_ATTACHMENT)
        const sandbox = frame.sandbox
        expect(typeof sandbox).toBe('string')
        const tokens = String(sandbox).split(/\s+/).filter(Boolean)
        expect(tokens).toEqual(open ? ['allow-top-navigation-by-user-activation'] : [])
        expect(frame.referrerPolicy).toBe('no-referrer')
      }
    }
  )
})
