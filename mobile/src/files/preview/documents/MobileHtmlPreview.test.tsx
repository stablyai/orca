import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileHtmlPreview } from './MobileHtmlPreview'

const linkGrant = vi.hoisted(() => ({ open: true }))

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  View: 'View'
}))
vi.mock('../../../theme/themed-styles', () => ({
  themedStyleSheet: (factory: () => unknown) => factory,
  useThemedStyles: (factory: () => unknown) => factory()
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

function renderFrame(): Record<string, unknown> {
  let rendered: ReactTestRenderer | undefined
  act(() => {
    rendered = create(
      createElement(MobileHtmlPreview, {
        html: SCRIPTED_ATTACHMENT,
        mode: 'preview',
        renderSource: () => null
      })
    )
  })
  renderer = rendered
  const [frame] = rendered?.root.findAll((node) => node.type === 'iframe') ?? []
  return frame?.props ?? {}
}

describe('MobileHtmlPreview frame', () => {
  it.each([true, false])(
    'never grants scripts, same-origin, forms or popups to the document (links open: %s)',
    (open) => {
      linkGrant.open = open
      const frame = renderFrame()
      expect(frame.srcDoc).toBe(SCRIPTED_ATTACHMENT)
      const sandbox = frame.sandbox
      expect(typeof sandbox).toBe('string')
      const tokens = String(sandbox).split(/\s+/).filter(Boolean)
      expect(tokens).toEqual(open ? ['allow-top-navigation-by-user-activation'] : [])
      expect(frame.referrerPolicy).toBe('no-referrer')
    }
  )
})
