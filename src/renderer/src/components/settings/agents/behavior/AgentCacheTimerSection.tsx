import type React from 'react'
import { useId } from 'react'
import { Timer } from 'lucide-react'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useAppStore } from '../../../../store/index'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import {
  getAgentCacheTimerDurationSearchEntry,
  getAgentCacheTimerSearchEntries
} from './agent-cache-timer-search'
import { AGENT_CACHE_TIMER_CARD_ID, AGENT_CACHE_TIMER_DURATION_ROW_ID } from '../agents-search'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsGroup } from '../../section-layout/SettingsGroup'

type AgentCacheTimerSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function AgentCacheTimerSection({
  settings,
  updateSettings
}: AgentCacheTimerSectionProps): React.JSX.Element {
  const t = useTranslate()
  const durationId = useId()
  return (
    <SettingsGroup
      id={AGENT_CACHE_TIMER_CARD_ID}
      title={t('auto.components.settings.AgentCacheTimerSection.915265188a', 'Prompt cache timer')}
      description={t(
        'auto.components.settings.AgentCacheTimerSection.fe590653c1',
        'After Claude’s cache expires, your next message resends the full conversation and may cost more.'
      )}
    >
      <SearchableSetting
        title={t('auto.components.settings.AgentCacheTimerSection.988e060497', 'Cache timer')}
        description={t(
          'auto.components.settings.AgentCacheTimerSection.9c20253679',
          'Show a countdown after a Claude agent becomes idle.'
        )}
        keywords={getAgentCacheTimerSearchEntries().flatMap((entry) => [
          entry.title,
          entry.description ?? '',
          ...(entry.keywords ?? [])
        ])}
        className="flex items-center justify-between gap-4 py-3"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-2">
            <Timer className="size-4 text-muted-foreground" />
            <Label>
              {t('auto.components.settings.AgentCacheTimerSection.988e060497', 'Cache timer')}
            </Label>
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.AgentCacheTimerSection.487b176240',
              'Show a sidebar countdown when Claude goes idle.'
            )}
          </p>
        </div>
        <Switch
          aria-label={t(
            'auto.components.settings.AgentCacheTimerSection.988e060497',
            'Cache timer'
          )}
          checked={settings.promptCacheTimerEnabled}
          onCheckedChange={() => {
            const enabling = !settings.promptCacheTimerEnabled
            updateSettings({ promptCacheTimerEnabled: enabling })
            if (enabling) {
              useAppStore.getState().seedCacheTimersForIdleTabs()
            }
          }}
        />
      </SearchableSetting>

      {settings.promptCacheTimerEnabled && (
        <SearchableSetting
          id={AGENT_CACHE_TIMER_DURATION_ROW_ID}
          title={t('auto.components.settings.AgentCacheTimerSection.eec81ddfee', 'Timer duration')}
          description={t(
            'auto.components.settings.AgentCacheTimerSection.80c454e8a6',
            "Match this to your provider's cache TTL."
          )}
          keywords={getAgentCacheTimerDurationSearchEntry().keywords}
          className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 sm:pl-7"
        >
          <div className="min-w-0 grow basis-44 space-y-0.5">
            <Label htmlFor={durationId}>
              {t('auto.components.settings.AgentCacheTimerSection.eec81ddfee', 'Timer duration')}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.AgentCacheTimerSection.8b9e202e0a',
                'Match your provider’s cache duration. Defaults to 5 minutes.'
              )}
            </p>
          </div>
          <Select
            value={String(settings.promptCacheTtlMs)}
            onValueChange={(v) => updateSettings({ promptCacheTtlMs: Number(v) })}
          >
            <SelectTrigger id={durationId} size="sm" className="max-w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="300000">
                {t('auto.components.settings.AgentCacheTimerSection.54395ecd7c', '5 minutes')}
              </SelectItem>
              <SelectItem value="3600000">
                {t('auto.components.settings.AgentCacheTimerSection.05de84a104', '1 hour')}
              </SelectItem>
            </SelectContent>
          </Select>
        </SearchableSetting>
      )}
    </SettingsGroup>
  )
}
