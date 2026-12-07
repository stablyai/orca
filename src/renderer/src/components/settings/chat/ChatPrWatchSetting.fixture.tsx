import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import {
  DEFAULT_PR_WATCH_EVENTS,
  type PrWatchSettings
} from '../../../../../shared/settings/pr-watch-settings'
import { ChatTurnActivitySetting } from './ChatTurnActivitySetting'

function TurnActivityPreview({ prWatch }: { prWatch: PrWatchSettings }): React.JSX.Element | null {
  const settings = useAppStore((state) => state.settings)
  const updateSettings = useAppStore((state) => state.updateSettings)
  if (!settings) {
    return null
  }
  return (
    <div className="settings-view-shell bg-background p-6 text-foreground">
      <div className="mx-auto max-w-[720px]">
        <ChatTurnActivitySetting
          settings={{ ...settings, prWatch }}
          updateSettings={updateSettings}
          forceVisible
        />
      </div>
    </div>
  )
}

export const wakeMode = defineFixture({
  width: 780,
  render: () => (
    <TurnActivityPreview
      prWatch={{
        mode: 'wake',
        events: { ...DEFAULT_PR_WATCH_EVENTS }
      }}
    />
  )
})

export const showOnlyMode = defineFixture({
  width: 780,
  render: () => (
    <TurnActivityPreview
      prWatch={{
        mode: 'show',
        events: { ...DEFAULT_PR_WATCH_EVENTS }
      }}
    />
  )
})

export const priorHideUpgradeTip = defineFixture({
  width: 780,
  render: () => (
    <TurnActivityPreview
      prWatch={{
        mode: 'wake',
        events: { ...DEFAULT_PR_WATCH_EVENTS },
        migratedFromLegacyHide: true
      }}
    />
  )
})
