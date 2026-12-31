import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { TextInputModal } from './TextInputModal'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Text: 'Text',
  View: 'View',
  StyleSheet: { create: (styles: unknown) => styles },
  Keyboard: { dismiss: () => undefined }
}))

vi.mock('../../theme/mobile-theme', () => ({
  spacing: { sm: 4, md: 8, lg: 16 },
  radii: {},
  typography: {}
}))
vi.mock('../../theme/themed-styles', () => ({
  themedStyleSheet: (factory: unknown) => factory,
  useThemedStyles: (styles: unknown) => styles
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => ({ textSecondary: '#888' })
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../settings/settings-screen-frame', () => ({
  SettingsNote: 'SettingsNote',
  settingsScreenStylesSheet: () => ({})
}))
vi.mock('../composer-input/composer-input-styles', () => ({
  groupFieldStylesSheet: () => ({})
}))
// Mirrors the drawer's contract: a backdrop tap closes only when it is dismissible.
vi.mock('../bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: (props: {
    visible: boolean
    dismissible?: boolean
    onClose: () => void
    children: ReactNode
  }) =>
    props.visible
      ? createElement(
          'bottom-drawer',
          null,
          createElement('backdrop', {
            onPress: () => {
              if (props.dismissible !== false) props.onClose()
            }
          }),
          props.children
        )
      : null
}))
vi.mock('../composer-input/TextField', () => ({
  TextField: (props: Record<string, unknown>) => createElement('text-field', props)
}))
vi.mock('../nav-bar/SheetHeader', () => ({
  SheetHeader: (props: Record<string, unknown>) => createElement('sheet-header', props)
}))

function renderModal(onCancel: () => void): ReactTestRenderer {
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(
      createElement(TextInputModal, {
        visible: true,
        title: 'Check command',
        defaultValue: '',
        onSubmit: () => undefined,
        onCancel
      })
    )
  })
  return renderer
}

describe('TextInputModal typed text and the backdrop tap', () => {
  it('keeps typed text when a tap lands beside the sheet', () => {
    const onCancel = vi.fn()
    const renderer = renderModal(onCancel)
    act(() => {
      renderer.root.findByType('text-field').props.onChangeText('npm test')
    })
    act(() => {
      renderer.root.findByType('backdrop').props.onPress()
    })
    expect(onCancel).not.toHaveBeenCalled()
    expect(renderer.root.findByType('text-field').props.value).toBe('npm test')
  })

  it('still closes and drops the text through Cancel', () => {
    const onCancel = vi.fn()
    const renderer = renderModal(onCancel)
    act(() => {
      renderer.root.findByType('text-field').props.onChangeText('npm test')
    })
    act(() => {
      renderer.root.findByType('sheet-header').props.leading.onPress()
    })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
