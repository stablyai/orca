import { useId, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { useAgentLaunchFieldWrite } from './use-agent-launch-field-write'
import {
  AGENT_DEFAULT_ENV_DRAFT_MAX_BYTES,
  stringifyAgentDefaultEnvDraft
} from './agent-default-env-draft'
import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'

type Draft = { previous: string | null; name: string; value: string }

export function AgentEnvironmentRows({
  names,
  values,
  save,
  remove,
  disabled,
  reset
}: {
  names: readonly string[]
  values?: Record<string, string>
  save: (previous: string | null, name: string, value: string) => void | Promise<void>
  remove: (name: string) => void | Promise<void>
  disabled?: boolean
  reset?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<Draft | null>(null)
  const { pending, write } = useAgentLaunchFieldWrite()
  const errorId = useId()
  const busy = disabled || pending
  const nameLabel = t('settings.agents.environmentName', 'Environment variable name')
  const valueLabel = t('settings.agents.newEnvironment', 'Value')
  const newRow = draft !== null && draft.previous === null
  let error = ''
  if (draft && draft.name !== draft.previous) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(draft.name)) {
      error = t(
        'settings.agents.invalidVariableName',
        'Use letters, digits and underscores. Start with a letter or underscore.'
      )
    } else if (names.includes(draft.name)) {
      error = t('settings.agents.duplicateVariableName', 'This name is already in use.')
    }
  }
  if (draft && values) {
    const next = { ...values }
    if (draft.previous !== null) {
      delete next[draft.previous]
    }
    if (
      isClipboardTextByteLengthOverLimit(
        stringifyAgentDefaultEnvDraft({ ...next, [draft.name]: draft.value }),
        AGENT_DEFAULT_ENV_DRAFT_MAX_BYTES
      )
    ) {
      error = t(
        'auto.components.settings.AgentsPane.3f1bdf3cb4',
        'Environment variables are too large to save safely.'
      )
    }
  }
  const commit = (): void => {
    if (!draft || error || busy) {
      return
    }
    const { previous, name, value } = draft
    if (previous !== null && name === previous && values?.[previous] === value) {
      setDraft(null)
      return
    }
    write(
      'save',
      () => save(previous, name, value),
      () => setDraft(null)
    )
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {t('auto.components.settings.AgentsPane.8fbe1f37c1', 'Environment variables')}
        </span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={busy || draft !== null}
          onClick={() => setDraft({ previous: null, name: '', value: '' })}
        >
          {t('settings.agents.addVariable', 'Add variable')}
        </Button>
        {!busy && !draft && reset}
      </div>
      {[...names, ...(newRow ? [null] : [])].map((previous) => {
        const active = draft !== null && draft.previous === previous
        const row = active
          ? draft
          : {
              previous,
              name: previous ?? '',
              value: previous === null ? '' : (values?.[previous] ?? '')
            }
        const locked = busy || (!!draft && !active)
        // Keep the original value until onChange because password inputs strip line breaks.
        const multilineValue = /[\r\n]/.test(row.value)
        return (
          <div
            key={previous === null ? 'new' : `saved-${previous}`}
            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1"
            onBlur={(event) => {
              if (active && !event.currentTarget.contains(event.relatedTarget)) {
                commit()
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !busy) {
                setDraft(null)
              }
              if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
                commit()
              }
            }}
          >
            <label className="contents text-xs text-muted-foreground">
              <span className="col-start-1 row-start-1">
                {t('settings.agents.variableNameLabel', 'Name')}
              </span>
              <Input
                aria-label={nameLabel}
                placeholder={nameLabel}
                value={row.name}
                variant="code"
                className="col-start-1 row-start-2 h-7 min-w-0"
                readOnly={locked || (!values && previous !== null)}
                spellCheck={false}
                aria-invalid={active && !!error}
                aria-describedby={active && error ? errorId : undefined}
                onChange={(event) => setDraft({ ...row, name: event.target.value })}
              />
            </label>
            <label className="contents text-xs text-muted-foreground">
              <span className="col-start-2 row-start-1">{valueLabel}</span>
              <Input
                type="password"
                aria-label={t('settings.agents.environmentValue', 'Value for {{name}}', {
                  name: row.name || nameLabel
                })}
                placeholder={
                  (!values && previous !== null) || multilineValue
                    ? t('settings.agents.savedEnvironment', 'Saved value · enter to replace')
                    : valueLabel
                }
                value={multilineValue ? '' : row.value}
                readOnly={locked}
                autoComplete="off"
                spellCheck={false}
                variant="code"
                className="col-start-2 row-start-2 h-7 min-w-0"
                onChange={(event) => setDraft({ ...row, value: event.target.value })}
              />
            </label>
            <div className="col-start-3 row-start-2 flex items-center gap-1">
              {active && (
                <Button type="button" size="xs" disabled={busy || !!error} onClick={commit}>
                  {t('settings.agents.save', 'Save')}
                </Button>
              )}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
                disabled={locked}
                onClick={() => {
                  if (active) {
                    setDraft(null)
                  } else if (previous !== null) {
                    write('remove', () => remove(previous))
                  }
                }}
              >
                {active
                  ? t('common.cancel', 'Cancel')
                  : t('settings.agents.removeEnvironment', 'Remove')}
              </Button>
            </div>
          </div>
        )
      })}
      {error && draft?.name && (
        <p id={errorId} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
