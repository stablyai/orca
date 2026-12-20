import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { hookMount } from '../../test-support/rpc-recording/react-mounting/hook-mount'
import { useMobileBrowserPageMenu } from './use-mobile-browser-page-menu'

vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)

vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

vi.mock('../../platform/clipboard/clipboard', () => ({
  useClipboardWriter: () => ({ writeText: vi.fn(async () => undefined) })
}))

vi.mock('../../platform/external-links/external-link', () => ({
  canOpenExternalLink: () => true,
  openExternalLink: vi.fn(async () => undefined)
}))

vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: vi.fn()
}))

describe('useMobileBrowserPageMenu', () => {
  function renderMenu(options: {
    url: string
    controlsDisabled?: boolean
    onPaste?: () => void
  }): ActionSheetAction[][] {
    let groups: ActionSheetAction[][] = []
    const hook = hookMount(() => {
      groups = useMobileBrowserPageMenu({
        url: options.url,
        canGoForward: false,
        controlsDisabled: options.controlsDisabled ?? false,
        browserViewMode: 'mobile',
        selectBrowserViewMode: vi.fn(),
        goForward: vi.fn(),
        proceedUnsafe: null,
        onToast: vi.fn(),
        onPaste: options.onPaste
      })
    })
    hook.mount()
    onTestFinished(() => hook.unmount())
    return groups
  }

  it('includes Paste in the page group when not blank and invokes onPaste', () => {
    const onPaste = vi.fn()
    const groups = renderMenu({ url: 'https://example.com', onPaste })
    const pasteAction = groups[0]?.find((action) => action.id === 'paste')
    expect(pasteAction).toBeDefined()
    expect(pasteAction?.label).toBe('Paste')
    expect(pasteAction?.disabled).toBe(false)
    pasteAction?.onPress()
    expect(onPaste).toHaveBeenCalledTimes(1)
  })

  it('disables Paste when controlsDisabled is true', () => {
    const onPaste = vi.fn()
    const groups = renderMenu({
      url: 'https://example.com',
      controlsDisabled: true,
      onPaste
    })
    const pasteAction = groups[0]?.find((action) => action.id === 'paste')
    expect(pasteAction).toBeDefined()
    expect(pasteAction?.disabled).toBe(true)
  })

  it('omits Paste when the URL is blank', () => {
    const onPaste = vi.fn()
    const blankGroups = renderMenu({ url: 'about:blank', onPaste })
    const emptyGroups = renderMenu({ url: '', onPaste })
    expect(blankGroups.flat().find((action) => action.id === 'paste')).toBeUndefined()
    expect(emptyGroups.flat().find((action) => action.id === 'paste')).toBeUndefined()
  })
})
