import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { WakaTimeSettings } from '../../../../../shared/wakatime/wakatime-types'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'

type WakaTimeTimingGroupProps = {
  isRemoteHost: boolean
  waka: WakaTimeSettings
  patchWakaTime: (patch: Partial<WakaTimeSettings>) => void
}

export function WakaTimeTimingGroup({
  isRemoteHost,
  waka,
  patchWakaTime
}: WakaTimeTimingGroupProps): React.JSX.Element {
  const t = useTranslate()
  const [excludeDraft, setExcludeDraft] = useState<string | null>(null)
  const excludeValue = excludeDraft ?? waka.excludePatterns.join(', ')

  return (
    <SettingsGroup title={t('wakatime.settings.statusBarAndTiming', 'Status Bar & Timing')}>
      {!isRemoteHost ? (
        <>
          <SettingsSwitchRow
            label={t('wakatime.settings.statusBarEnabled', 'Show in status bar')}
            checked={waka.statusBarEnabled}
            onChange={() => patchWakaTime({ statusBarEnabled: !waka.statusBarEnabled })}
          />
          <SettingsSwitchRow
            label={t('wakatime.settings.statusBarShowToday', "Show today's total")}
            checked={waka.statusBarShowToday}
            onChange={() => patchWakaTime({ statusBarShowToday: !waka.statusBarShowToday })}
          />
          <SettingsSwitchRow
            label={t('wakatime.settings.statusBarShowActivity', 'Show active file in status bar')}
            checked={waka.statusBarShowActivity}
            onChange={() => patchWakaTime({ statusBarShowActivity: !waka.statusBarShowActivity })}
          />
        </>
      ) : null}
      <SettingsRow
        label={t('wakatime.settings.heartbeatInterval', 'Heartbeat interval (seconds)')}
        description={t(
          'wakatime.settings.heartbeatIntervalDesc',
          'Minimum interval between repeated heartbeats for the same entity (30 to 600s).'
        )}
        control={
          <Input
            type="number"
            variant="code"
            min={30}
            max={600}
            value={waka.heartbeatIntervalSeconds}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10)
              if (Number.isFinite(parsed)) {
                patchWakaTime({ heartbeatIntervalSeconds: parsed })
              }
            }}
            className="h-8 w-24"
          />
        }
      />
      <SettingsRow
        label={t('wakatime.settings.flushInterval', 'Batch flush interval (seconds)')}
        description={t(
          'wakatime.settings.flushIntervalDesc',
          'How often queued heartbeats are batched and sent to wakatime-cli (10 to 120s). File saves flush immediately.'
        )}
        control={
          <Input
            type="number"
            variant="code"
            min={10}
            max={120}
            value={waka.flushIntervalSeconds}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10)
              if (Number.isFinite(parsed)) {
                patchWakaTime({ flushIntervalSeconds: parsed })
              }
            }}
            className="h-8 w-24"
          />
        }
      />
      <SettingsRow
        label={t('wakatime.settings.excludePatterns', 'Excluded path segments')}
        description={t(
          'wakatime.settings.excludePatternsDesc',
          'Comma-separated folder or file names skipped from file heartbeats.'
        )}
        control={
          <Input
            type="text"
            variant="code"
            value={excludeValue}
            onChange={(event) => setExcludeDraft(event.target.value)}
            onBlur={() => {
              if (excludeDraft === null) {
                return
              }
              const parsed = excludeDraft
                .split(',')
                .map((item) => item.trim())
                .filter((item) => item.length > 0)
              setExcludeDraft(null)
              patchWakaTime({ excludePatterns: parsed })
            }}
            className="h-8 w-64"
          />
        }
      />
    </SettingsGroup>
  )
}
