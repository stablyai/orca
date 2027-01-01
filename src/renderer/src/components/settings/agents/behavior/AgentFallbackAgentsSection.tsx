// Settings > Agents: the shared fallback-agent lists bot chats and workers move through on a usage limit.
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { SharedFallbackAgentsSetting } from '../../fallback-agents/SharedFallbackAgentsSetting'
import { useSharedFallbackLists } from '../../fallback-agents/use-shared-fallback-lists'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import {
  AGENT_FALLBACK_AGENTS_SECTION_ID,
  getChatFallbackAgentsDescription,
  getChatFallbackAgentsTitle,
  getFallbackAgentsDescription,
  getFallbackAgentsSearchEntry,
  getFallbackAgentsTitle,
  getWorkerFallbackAgentsDescription,
  getWorkerFallbackAgentsTitle
} from './fallback-agents-copy'

export function AgentFallbackAgentsSection({
  settings,
  hostScope
}: {
  settings: GlobalSettings
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const { chat, worker, hostLabel } = useSharedFallbackLists(settings, hostScope)
  return (
    <SettingsGroup
      id={AGENT_FALLBACK_AGENTS_SECTION_ID}
      title={getFallbackAgentsTitle(t)}
      description={`${getFallbackAgentsDescription(t)} ${t('settings.bots.sharedProviderWarning', 'Switching providers during a model change or fallback may send messages and context to another provider.')}`}
    >
      <SearchableSetting
        title={getFallbackAgentsTitle(t)}
        description={getFallbackAgentsDescription(t)}
        keywords={getFallbackAgentsSearchEntry().keywords}
      >
        <SharedFallbackAgentsSetting
          list={chat}
          hostScope={hostScope}
          hostLabel={hostLabel}
          setting="sharedFallbackAgents"
          title={getChatFallbackAgentsTitle(t)}
          description={getChatFallbackAgentsDescription(t)}
        />
        <SharedFallbackAgentsSetting
          list={worker}
          hostScope={hostScope}
          hostLabel={hostLabel}
          setting="sharedWorkerFallbackAgents"
          title={getWorkerFallbackAgentsTitle(t)}
          description={getWorkerFallbackAgentsDescription(t)}
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}
