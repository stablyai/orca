import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { BrowserLinkRoutingSetting } from './BrowserLinkRoutingSetting'

const BROWSERS = [
  { id: 'com.google.Chrome', name: 'Google Chrome' },
  { id: 'com.microsoft.edgemac', name: 'Microsoft Edge' },
  { id: 'com.apple.Safari', name: 'Safari' }
]

function seededSettings(): GlobalSettings {
  const { settings } = useAppStore.getState()
  if (!settings) {
    throw new Error('The fixture store has no seeded settings.')
  }
  return { ...settings, externalBrowserId: 'com.microsoft.edgemac' }
}

// Dropdown open with Microsoft Edge chosen as the default browser.
export const linkRoutingOpen = defineFixture({
  width: 640,
  setup: () => {
    window.api.shell.listBrowsers = async () => BROWSERS
    useAppStore.setState({ settings: seededSettings() })
  },
  render: () => (
    <div style={{ paddingTop: 110, paddingBottom: 60 }}>
      <BrowserLinkRoutingSetting settings={seededSettings()} isMac updateSettings={() => {}} />
    </div>
  ),
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    const trigger = frame.querySelector<HTMLElement>('[data-slot="select-trigger"]')
    trigger?.focus()
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  }
})
