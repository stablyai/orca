// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Sheet } from '../../../ui/components/Sheet'
import { TerminalMoreKeysSheet } from './TerminalMoreKeysSheet'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('lucide-react-native', () => {
  const Icon = () => null
  return {
    Check: Icon,
    ClipboardPaste: Icon,
    Image: Icon,
    Monitor: Icon,
    Paperclip: Icon,
    Plus: Icon
  }
})
// react-native-css doesn't load under vitest; its className primitives render as react-native-web's.
vi.mock('../../../ui/primitives', async () => {
  const web = await vi.importActual<Record<string, unknown>>('react-native-web')
  return {
    View: web.View,
    Text: web.Text,
    Pressable: web.Pressable,
    ScrollView: web.ScrollView,
    MotionSurface: web.View,
    cn: () => ''
  }
})
vi.mock('../../../components/motion/css-transition', () => ({ cssTransition: () => ({}) }))
vi.mock('../../../ui/components/sheet-header', () => ({ SheetHeader: () => null }))
vi.mock('../../../platform/haptics/haptics', () => ({ triggerMediumImpact: () => {} }))

// Control the drawer's animation boundary so the same mounted sheet can reopen before it closes.
const drawer = vi.hoisted<{ afterClose: (() => void) | undefined }>(() => ({
  afterClose: undefined
}))
vi.mock('../../../ui/components/Sheet', () => ({
  Sheet: ({ children, onAfterClose, visible }: ComponentProps<typeof Sheet>) => {
    drawer.afterClose = onAfterClose
    return visible ? children : null
  }
}))

it('drops a pending phone attachment when More reopens during the close', () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const picked: string[] = []
  const noop = () => {}
  const render = (visible: boolean) => {
    act(() => {
      root.render(
        <TerminalMoreKeysSheet
          rowKeyIds={new Set()}
          keyRow={null}
          showClose
          visible={visible}
          onClose={() => render(false)}
          canSend
          canPaste={false}
          isAttaching={false}
          isAttachmentBusy={false}
          phoneDisplay
          builtInKeys={[]}
          customKeys={[]}
          onPaste={noop}
          onAttachImage={() => picked.push('Photo')}
          onAttachFile={() => picked.push('File')}
          onToggleDisplay={noop}
          onBuiltInKey={noop}
          onSpecialKey={noop}
          onCustomKey={noop}
          onDeleteCustomKey={noop}
          onAddCustomKey={noop}
        />
      )
    })
  }
  const press = (name: string) => {
    const button = container.querySelector(`[aria-label="${name}"]`)
    if (!button) {
      throw new Error(`no button labelled ${name}`)
    }
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    })
  }

  try {
    render(true)
    press('Photo')
    expect(container.querySelector('[aria-label="Photo"]')).toBeNull()
    expect(picked).toEqual([])

    render(true)
    press('File')
    const finishedClosing = drawer.afterClose
    if (!finishedClosing) {
      throw new Error('no after-close callback')
    }
    expect(picked).toEqual([])
    act(finishedClosing)
    expect(picked).toEqual(['File'])
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
