import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { NativeChatSettingsButton } from './NativeChatSettingsButton'
import { useAppStore } from '../../../store/index'

function renderSettingsMenu() {
  return (
    <div
      className="pane-title-overlay-layer h-80 bg-background p-2"
      data-pane-title-surface={
        useAppStore.getState().settings?.theme === 'light' ? 'light' : 'dark'
      }
      style={{ position: 'relative' }}
    >
      <div className="pane-title-bar" data-active-pane="" data-chromeless="">
        <div className="pane-title-actions ml-auto">
          <NativeChatSettingsButton />
        </div>
      </div>
    </div>
  )
}

async function openMenu(frame: HTMLElement): Promise<void> {
  await setRendererUiLanguage('en')
  frame
    .querySelector<HTMLButtonElement>('button')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}

export const menu = defineFixture({
  width: 320,
  setup: () => {
    useAppStore.setState((state) => ({
      settings: state.settings
        ? { ...state.settings, nativeChatAppearance: undefined }
        : state.settings
    }))
  },
  render: renderSettingsMenu,
  interact: openMenu
})

export const menuWideCustom = defineFixture({
  width: 320,
  setup: () => {
    useAppStore.setState((state) => ({
      settings: state.settings
        ? {
            ...state.settings,
            nativeChatAppearance: { width: 'wide', wideWidth: 1200 }
          }
        : state.settings
    }))
  },
  render: renderSettingsMenu,
  interact: openMenu
})

export const menuLargeText = defineFixture({
  width: 320,
  setup: () => {
    useAppStore.setState((state) => ({
      settings: state.settings
        ? { ...state.settings, nativeChatAppearance: { fontSize: 22 } }
        : state.settings
    }))
  },
  render: renderSettingsMenu,
  interact: openMenu
})
