import { useId } from 'react'
import { Bot, Sparkles, Terminal } from 'lucide-react'
import type { AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '../../../ui/select'
import {
  DEFAULT_AGENT_AUTO_VALUE,
  DEFAULT_AGENT_BLANK_VALUE,
  defaultTuiAgentToSelectValue,
  resolveDefaultAgentSelectOptions,
  selectValueToDefaultTuiAgent
} from './default-agent-select-value'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  isCustomAcpAgentId,
  type CustomAcpAgentId
} from '../../../../../../shared/agent-launch/custom-acp/custom-acp-agent'

/** This computer's switched-on custom ACP agents; a paired host's page offers none. */
export type DefaultAgentCustomChoices = {
  agents: readonly { id: CustomAcpAgentId; name: string }[]
  /** The saved custom default, which takes Auto's place while set. */
  selected: CustomAcpAgentId | null
  onSelect: (agent: CustomAcpAgentId) => void
}

export type DefaultAgentSettingProps = {
  value: GlobalSettings['defaultTuiAgent'] | undefined
  loading?: boolean
  agents: readonly AgentCatalogEntry[]
  disabledTuiAgents?: readonly TuiAgent[] | null
  catalog?: readonly AgentCatalogEntry[]
  custom?: DefaultAgentCustomChoices
  onChange: (agent: GlobalSettings['defaultTuiAgent']) => void
}

function DefaultAgentOptionLabel({
  icon,
  label
}: {
  icon: React.ReactNode
  label: string
}): React.JSX.Element {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span className="inline-flex size-4 shrink-0 items-center justify-center [&_svg]:text-current">
        {icon}
      </span>
      <span className="truncate">{label}</span>
    </span>
  )
}

export function DefaultAgentSetting({
  value,
  loading = false,
  agents,
  disabledTuiAgents,
  catalog = agents,
  custom,
  onChange
}: DefaultAgentSettingProps): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const title = t('settings.agents.defaultAgentTitle', 'Default agent')
  const selectValue = custom?.selected ?? defaultTuiAgentToSelectValue(value)
  const options = resolveDefaultAgentSelectOptions({
    installedAgents: agents,
    disabledTuiAgents,
    savedDefault: value,
    catalog
  })

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h3 id={labelId} className="text-sm font-semibold">
        {title}
      </h3>
      <Select
        value={loading ? '' : selectValue}
        disabled={loading}
        onValueChange={(next) =>
          isCustomAcpAgentId(next)
            ? custom?.onSelect(next)
            : onChange(selectValueToDefaultTuiAgent(next))
        }
      >
        <SelectTrigger size="sm" aria-labelledby={labelId} className="w-52 max-w-full">
          {loading ? <span className="h-4" /> : <SelectValue />}
        </SelectTrigger>
        <SelectContent position="popper" align="end">
          <SelectItem value={DEFAULT_AGENT_AUTO_VALUE}>
            <DefaultAgentOptionLabel
              icon={<Sparkles className="size-3.5" />}
              label={t('settings.agents.defaultAgentAuto', 'Auto')}
            />
          </SelectItem>
          <SelectItem value={DEFAULT_AGENT_BLANK_VALUE}>
            <DefaultAgentOptionLabel
              icon={<Terminal className="size-3.5" />}
              label={t('auto.components.agent.AgentCombobox.986f946354', 'Blank Terminal')}
            />
          </SelectItem>
          {options.length > 0 ? <SelectSeparator /> : null}
          {options.map((agent) => (
            <SelectItem key={agent.id} value={agent.id}>
              <DefaultAgentOptionLabel
                icon={<AgentVariantIcon agent={agent.id} size={14} />}
                label={agent.label}
              />
            </SelectItem>
          ))}
          {custom && custom.agents.length > 0 ? <SelectSeparator /> : null}
          {custom?.agents.map((agent) => (
            <SelectItem key={agent.id} value={agent.id}>
              <DefaultAgentOptionLabel icon={<Bot className="size-3.5" />} label={agent.name} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
