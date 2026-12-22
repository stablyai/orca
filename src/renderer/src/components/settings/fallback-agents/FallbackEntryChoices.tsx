// A fallback row's model and effort pickers: Default plus the agent's listed models and efforts.
import { useTranslate } from '@/i18n/use-translate'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  fallbackEffortChoices,
  type FallbackAgentEntry
} from '../../../../../shared/settings/fallback-agent-entries'
import { fallbackChoiceRepeats, fallbackRowModelChoices } from './fallback-agent-list-edit'

// Radix Select items cannot hold an empty value, so Default has a token of its own.
const DEFAULT = '__default__'

export function FallbackEntryChoices({
  list,
  index,
  agentName,
  disabled,
  onModel,
  onEffort
}: {
  list: readonly FallbackAgentEntry[]
  index: number
  agentName: string
  disabled: boolean
  onModel: (model: string | undefined) => void
  onEffort: (effort: string | undefined) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const entry = list[index]
  if (!entry) {
    return null
  }
  const models = fallbackRowModelChoices(entry)
  const efforts = entry.model ? fallbackEffortChoices(entry.agent, entry.model) : []
  // A pick the list refuses: it would repeat another entry.
  const repeats = (model: string | undefined) => fallbackChoiceRepeats(list, index, { model })
  const effortRepeats = (effort: string | undefined) =>
    fallbackChoiceRepeats(list, index, { effort })
  const defaultLabel = t('settings.fallbackAgents.defaultChoice', 'Default')
  return (
    <>
      {models.length > 0 ? (
        <Select
          value={entry.model ?? DEFAULT}
          disabled={disabled}
          onValueChange={(value) => onModel(value === DEFAULT ? undefined : value)}
        >
          <SelectTrigger
            size="xs"
            data-control="model"
            className="max-w-[130px] min-w-0 shrink"
            aria-label={t('settings.fallbackAgents.model', 'Model for {{agent}}', {
              agent: agentName
            })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            <SelectItem value={DEFAULT} disabled={repeats(undefined)}>
              {defaultLabel}
            </SelectItem>
            {models.map((model) => (
              <SelectItem key={model.id} value={model.id} disabled={repeats(model.id)}>
                {model.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {efforts.length > 0 ? (
        <Select
          value={entry.effort ?? DEFAULT}
          disabled={disabled}
          onValueChange={(value) => onEffort(value === DEFAULT ? undefined : value)}
        >
          <SelectTrigger
            size="xs"
            data-control="effort"
            className="max-w-[96px] min-w-0 shrink"
            aria-label={t('settings.fallbackAgents.effort', 'Effort for {{agent}}', {
              agent: agentName
            })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            <SelectItem value={DEFAULT} disabled={effortRepeats(undefined)}>
              {defaultLabel}
            </SelectItem>
            {efforts.map((effort) => (
              <SelectItem
                key={effort.value}
                value={effort.value}
                disabled={effortRepeats(effort.value)}
              >
                {effort.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </>
  )
}
