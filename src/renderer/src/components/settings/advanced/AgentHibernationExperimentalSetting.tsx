import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import {
  MAX_AGENT_HIBERNATION_IDLE_MS,
  MIN_AGENT_HIBERNATION_IDLE_MS,
  getEffectiveAgentHibernationIdleMs
} from '@/lib/agent-session/hibernation/agent-hibernation-planner'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { NumberField } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import { getExperimentalSearchEntry } from './experimental-search'

const MS_PER_MINUTE = 60 * 1000

export function AgentHibernationExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const enabled = settings.experimentalAgentHibernation === true
  // Use the planner’s clamped millisecond value/default while editing minutes.
  const idleMinutes = Math.round(
    getEffectiveAgentHibernationIdleMs(settings.agentHibernationIdleMs) / MS_PER_MINUTE
  )

  return (
    <SearchableSetting
      title={t(
        'auto.components.settings.ExperimentalPane.agentHibernation.title',
        'Put idle agents to sleep'
      )}
      description={t(
        'auto.components.settings.ExperimentalPane.agentHibernation.description',
        'Stop idle background agent terminals after a delay. Reopen to resume supported sessions.'
      )}
      keywords={getExperimentalSearchEntry(t).agentHibernation.keywords}
      className="space-y-3 py-3"
      id="experimental-agent-hibernation"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>
            {t(
              'auto.components.settings.ExperimentalPane.agentHibernation.title',
              'Put idle agents to sleep'
            )}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.ExperimentalPane.agentHibernation.copy',
              'Stop idle background agent terminals after a delay. Reopen to resume supported sessions. Agents started by Orca keep their launch options. Others may use current defaults. Experimental.'
            )}
          </p>
        </div>
        <Switch
          checked={enabled}
          aria-label={t(
            'auto.components.settings.ExperimentalPane.agentHibernation.toggleLabel',
            'Toggle agent sleep'
          )}
          onCheckedChange={() =>
            updateSettings({
              experimentalAgentHibernation: !enabled
            })
          }
        />
      </div>
      {enabled ? (
        <SettingsGroupNestedRows className="space-y-3">
          <NumberField
            className="py-0"
            label={t(
              'auto.components.settings.ExperimentalPane.agentHibernation.idleMinutesLabel',
              'Sleep after'
            )}
            description={t(
              'auto.components.settings.ExperimentalPane.agentHibernation.idleMinutesDescription',
              'Idle time after a background agent finishes.'
            )}
            value={idleMinutes}
            min={MIN_AGENT_HIBERNATION_IDLE_MS / MS_PER_MINUTE}
            max={MAX_AGENT_HIBERNATION_IDLE_MS / MS_PER_MINUTE}
            step={1}
            suffix={t(
              'auto.components.settings.ExperimentalPane.agentHibernation.idleMinutesSuffix',
              'minutes'
            )}
            onChange={(minutes) =>
              updateSettings({
                agentHibernationIdleMs: minutes * MS_PER_MINUTE
              })
            }
          />
        </SettingsGroupNestedRows>
      ) : null}
    </SearchableSetting>
  )
}
