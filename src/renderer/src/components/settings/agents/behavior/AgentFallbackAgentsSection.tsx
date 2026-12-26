// Settings > Agents: the shared fallback-agent list bot chats and workers move through on a usage limit.
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SharedFallbackAgentsSetting } from '../../fallback-agents/SharedFallbackAgentsSetting'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import {
  AGENT_FALLBACK_AGENTS_SECTION_ID,
  getFallbackAgentsDescription,
  getFallbackAgentsOrderDescription,
  getFallbackAgentsOrderTitle,
  getFallbackAgentsSearchEntry,
  getFallbackAgentsTitle
} from './fallback-agents-copy'

export function AgentFallbackAgentsSection({
  settings,
  hostScope
}: {
  settings: GlobalSettings
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsGroup
      id={AGENT_FALLBACK_AGENTS_SECTION_ID}
      title={getFallbackAgentsTitle(t)}
      description={getFallbackAgentsDescription(t)}
    >
      <SearchableSetting
        title={getFallbackAgentsTitle(t)}
        description={getFallbackAgentsDescription(t)}
        keywords={getFallbackAgentsSearchEntry().keywords}
      >
        <SharedFallbackAgentsSetting
          settings={settings}
          hostScope={hostScope}
          title={getFallbackAgentsOrderTitle(t)}
          description={getFallbackAgentsOrderDescription(t)}
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}
