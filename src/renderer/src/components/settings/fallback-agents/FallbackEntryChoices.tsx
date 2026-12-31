// A fallback row's model and effort pickers: Default, the agent's catalog and host-listed models,
// and a typed custom model.
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  fallbackEffortChoices,
  type FallbackAgentEntry
} from '#shared/bots/fallback/fallback-agent-entries'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { fallbackChoiceRepeats, fallbackRowModelChoices } from './fallback-agent-list-edit'
import { FallbackCustomModelInput } from './FallbackCustomModelInput'
import { useFallbackDiscoveredModels } from './use-fallback-discovered-models'

// Radix Select items cannot hold an empty value, so Default and Custom have tokens of their own;
// model values carry a prefix so a model id can never read as one of them.
const DEFAULT = 'default'
const CUSTOM = 'custom'
const modelValue = (model: string): string => `model:${model}`
// Efforts too, as OpenCode's launch efforts include one named `default`.
const effortValue = (effort: string): string => `effort:${effort}`

type Props = {
  list: readonly FallbackAgentEntry[]
  index: number
  agentName: string
  disabled: boolean
  /** The host whose listed models the menu adds; null keeps the catalog's. */
  catalogTarget: RuntimeClientTarget | null
  onModel: (model: string | undefined) => void
  onEffort: (effort: string | undefined) => void
}

export function FallbackEntryChoices(props: Props): React.JSX.Element | null {
  const entry = props.list[props.index]
  return entry ? <EntryChoices {...props} entry={entry} /> : null
}

function EntryChoices({
  list,
  index,
  entry,
  agentName,
  disabled,
  catalogTarget,
  onModel,
  onEffort
}: Props & { entry: FallbackAgentEntry }): React.JSX.Element {
  const t = useTranslate()
  const discovered = useFallbackDiscoveredModels(entry.agent, catalogTarget)
  const [typing, setTyping] = useState(false)
  const modelTrigger = useRef<HTMLButtonElement>(null)
  const refocus = useRef(false)
  useEffect(() => {
    if (!typing && refocus.current) {
      refocus.current = false
      modelTrigger.current?.focus()
    }
  }, [typing])
  if (typing) {
    return (
      <FallbackCustomModelInput
        list={list}
        index={index}
        agentName={agentName}
        disabled={disabled}
        onSave={(model) => {
          setTyping(false)
          onModel(model)
        }}
        onCancel={() => {
          refocus.current = true
          setTyping(false)
        }}
      />
    )
  }
  const models = fallbackRowModelChoices(entry, discovered)
  const efforts = entry.model ? fallbackEffortChoices(entry.agent, entry.model) : []
  // A pick the list refuses: it would repeat another entry.
  const repeats = (model: string | undefined) => fallbackChoiceRepeats(list, index, { model })
  const effortRepeats = (effort: string | undefined) =>
    fallbackChoiceRepeats(list, index, { effort })
  const defaultLabel = t('settings.fallbackAgents.defaultChoice', 'Default')
  return (
    <>
      <Select
        value={entry.model === undefined ? DEFAULT : modelValue(entry.model)}
        disabled={disabled}
        onValueChange={(value) =>
          value === CUSTOM
            ? setTyping(true)
            : onModel(value.startsWith('model:') ? value.slice('model:'.length) : undefined)
        }
      >
        <SelectTrigger
          ref={modelTrigger}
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
            <SelectItem key={model.id} value={modelValue(model.id)} disabled={repeats(model.id)}>
              {model.label}
            </SelectItem>
          ))}
          <SelectSeparator />
          <SelectItem value={CUSTOM}>
            {t('settings.fallbackAgents.customChoice', 'Custom model…')}
          </SelectItem>
        </SelectContent>
      </Select>
      {efforts.length > 0 ? (
        <Select
          value={entry.effort === undefined ? DEFAULT : effortValue(entry.effort)}
          disabled={disabled}
          onValueChange={(value) =>
            onEffort(value.startsWith('effort:') ? value.slice('effort:'.length) : undefined)
          }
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
                value={effortValue(effort.value)}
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
