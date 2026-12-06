import { useTranslate } from '@/i18n/use-translate'
import type {
  EndpointProfileActiveIds,
  EndpointProfileAgent,
  EndpointProfileSummary,
  EndpointProfileUpdateInput
} from '../../../../../../shared/endpoint-profiles/endpoint-profile-types'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { Switch } from '../../../ui/switch'
import { useEndpointProfileAgentLabel } from './endpoint-profile-labels'

const SELECTABLE_AGENTS: readonly EndpointProfileAgent[] = ['claude', 'qwen-code']
const NO_MODEL = '__agent-default__'

export function EndpointProfileUseControls({
  profile,
  active,
  disabled,
  onSelect,
  onUpdate
}: {
  profile: EndpointProfileSummary
  active: EndpointProfileActiveIds | undefined
  disabled: boolean
  onSelect: (agent: EndpointProfileAgent, id: string | null) => void
  onUpdate: (input: EndpointProfileUpdateInput) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const agentLabel = useEndpointProfileAgentLabel()
  const agents = SELECTABLE_AGENTS.filter((agent) => profile.agents.includes(agent))
  if (agents.length === 0 || active === undefined) {
    return null
  }
  const models = profile.models ?? []
  return (
    <div className="space-y-2">
      {agents.map((agent) => {
        const needed = agent === 'claude' ? 'anthropic' : 'openai'
        const compatible = profile.protocol === needed
        return (
          <label key={agent} className="flex items-center gap-2 text-sm">
            <Switch
              checked={active[agent] === profile.id}
              disabled={disabled || !compatible}
              onCheckedChange={(checked) => onSelect(agent, checked ? profile.id : null)}
            />
            {t('accounts.endpointProfiles.useFor', 'Use for new {{agent}} sessions', {
              agent: agentLabel(agent)
            })}
            {compatible ? null : (
              <span className="text-xs text-muted-foreground">
                {needed === 'anthropic'
                  ? t(
                      'accounts.endpointProfiles.needsAnthropic',
                      'Needs an Anthropic-compatible profile'
                    )
                  : t(
                      'accounts.endpointProfiles.needsOpenai',
                      'Needs an OpenAI-compatible profile'
                    )}
              </span>
            )}
          </label>
        )
      })}
      {models.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>{t('accounts.endpointProfiles.defaultModel', 'Default model')}</span>
          <Select
            value={profile.defaultModel ?? NO_MODEL}
            disabled={disabled}
            onValueChange={(value) =>
              onUpdate({ id: profile.id, defaultModel: value === NO_MODEL ? null : value })
            }
          >
            <SelectTrigger size="sm" className="max-w-full min-w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_MODEL}>
                {t('accounts.endpointProfiles.agentDefaultModel', 'First tested model')}
              </SelectItem>
              {models.map((model) => (
                <SelectItem key={model} value={model}>
                  {model}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <label className="flex items-center gap-2 text-sm">
        <Switch
          checked={profile.allowAutomations === true}
          disabled={disabled}
          onCheckedChange={(checked) => onUpdate({ id: profile.id, allowAutomations: checked })}
        />
        {t('accounts.endpointProfiles.allowAutomations', 'Also use for automations and bots')}
      </label>
    </div>
  )
}
