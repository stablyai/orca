import { defineFixture } from '../../../component-fixtures/component-fixture'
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

function openMenu(frame: HTMLElement): void {
  frame
    .querySelector<HTMLButtonElement>('button')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}

export const menu = defineFixture({
  width: 320,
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
