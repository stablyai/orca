// A typed model for a fallback row, checked by the rules the host saves the list with.
import { useState } from 'react'
import { Check, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useFieldError } from '@/components/ui/field-error'
import type { FallbackAgentEntry } from '#shared/bots/fallback/fallback-agent-entries'
import {
  fallbackCustomModelRefusal,
  type FallbackCustomModelRefusal
} from './fallback-agent-list-edit'

export function FallbackCustomModelInput({
  list,
  index,
  agentName,
  disabled,
  onSave,
  onCancel
}: {
  list: readonly FallbackAgentEntry[]
  index: number
  agentName: string
  /** The list can't be saved now (its host went away); typing and Cancel still work. */
  disabled: boolean
  onSave: (model: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [text, setText] = useState('')
  const [attempted, setAttempted] = useState(false)
  const refusal = fallbackCustomModelRefusal(list, index, text)
  const model = text.trim()
  const refusalText = (reason: FallbackCustomModelRefusal): string => {
    switch (reason) {
      case 'empty':
        return t('settings.fallbackAgents.customEmpty', 'Enter a model id.')
      case 'invalid':
        return t('settings.fallbackAgents.customInvalid', '"{{model}}" is not a valid model id.', {
          model
        })
      case 'provider-id':
        return t(
          'settings.fallbackAgents.customProviderId',
          'Use a provider/id model, such as anthropic/claude-sonnet-4-5.'
        )
      case 'unlisted':
        return t(
          'settings.fallbackAgents.customUnlisted',
          '{{agent}} runs only the models it lists.',
          {
            agent: agentName
          }
        )
      case 'repeat':
        return t(
          'settings.fallbackAgents.customRepeat',
          'The list already has {{agent}} on this model.',
          {
            agent: agentName
          }
        )
    }
  }
  const { props, hint } = useFieldError(attempted && refusal ? refusalText(refusal) : null)
  const submit = (): void => {
    if (disabled) {
      return
    }
    setAttempted(true)
    if (!refusal) {
      onSave(model)
    }
  }
  return (
    <div
      className="flex min-w-0 flex-col gap-0.5"
      data-owns-escape
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          // The editor closes, not the settings view around it.
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
      }}
    >
      <div className="flex items-center gap-0.5">
        <Input
          autoFocus
          density="compact"
          data-control="custom-model"
          className="w-[150px]"
          value={text}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder={t('settings.fallbackAgents.customPlaceholder', 'Model id')}
          aria-label={t('settings.fallbackAgents.customModel', 'Custom model for {{agent}}', {
            agent: agentName
          })}
          {...props}
          onChange={(event) => {
            setText(event.target.value)
            setAttempted(false)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              submit()
            }
          }}
        />
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={t('settings.fallbackAgents.customSave', 'Use model')}
          disabled={disabled}
          onClick={submit}
        >
          <Check />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={t('settings.fallbackAgents.customCancel', 'Cancel')}
          onClick={onCancel}
        >
          <X />
        </Button>
      </div>
      {hint}
    </div>
  )
}
