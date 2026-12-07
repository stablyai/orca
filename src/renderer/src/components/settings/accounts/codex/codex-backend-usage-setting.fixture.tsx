import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { useAppStore } from '../../../../store'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { CodexBackendUsageSetting } from './codex-backend-usage-setting'

function UsageSettingFixture(): React.JSX.Element | null {
  const settings = useAppStore((state) => state.settings)
  const updateSettings = useAppStore((state) => state.updateSettings)
  if (!settings) {
    return null
  }
  return (
    <div className="settings-view-shell bg-background p-8 text-foreground">
      <SettingsGroup title="Codex">
        <CodexBackendUsageSetting
          settings={settings}
          updateSettings={updateSettings}
          recordFeatureInteraction={() => {}}
        />
      </SettingsGroup>
    </div>
  )
}

export const on = defineFixture({ width: 720, render: () => <UsageSettingFixture /> })

export const off = defineFixture({
  ...on,
  store: { settings: { ...getDefaultSettings('/fixture'), codexBackendUsageEnabled: false } }
})

export const narrow = defineFixture({ ...off, width: 360 })

export const infoTooltip = defineFixture({
  ...on,
  interact: async (frame) => {
    frame.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    frame.querySelector<HTMLElement>('[data-slot="tooltip-trigger"]')?.focus()
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  }
})
