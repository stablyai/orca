import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../../store'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'

export function AntigravityUsageMetricSetting({
  entry
}: {
  entry: SettingsSearchEntry
}): React.JSX.Element {
  const t = useTranslate()
  const antigravityUsageMetric = useAppStore((state) => state.antigravityUsageMetric)
  const setAntigravityUsageMetric = useAppStore((state) => state.setAntigravityUsageMetric)
  return (
    <SearchableSetting {...entry}>
      <SettingsRow
        label={entry.title}
        description={entry.description}
        control={
          <SettingsSegmentedControl
            ariaLabel={entry.title}
            value={antigravityUsageMetric}
            onChange={setAntigravityUsageMetric}
            options={[
              {
                value: 'gemini-weekly',
                label: t(
                  'auto.components.settings.AppearanceWindowSidebarSection.antigravityMetricGemini',
                  'Gemini weekly'
                )
              },
              {
                value: 'claude-gpt-weekly',
                label: t(
                  'auto.components.settings.AppearanceWindowSidebarSection.antigravityMetricClaudeGpt',
                  'Claude/GPT weekly'
                )
              },
              {
                value: 'five-hour',
                label: t(
                  'auto.components.settings.AppearanceWindowSidebarSection.antigravityMetricFiveHour',
                  '5 hours'
                )
              }
            ]}
          />
        }
      />
    </SearchableSetting>
  )
}
