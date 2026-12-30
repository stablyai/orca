import { useRef, useState } from 'react'
import {
  isCustomTerminalPromptMode,
  mintCustomTerminalAgentId,
  type CustomTerminalAgentSummary,
  type CustomTerminalPromptMode
} from '#shared/agent-launch/catalog/custom-terminal-agent'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  CustomTerminalEnvironmentFields,
  type CustomTerminalEnvRow
} from './CustomTerminalEnvironmentFields'

export type CustomTerminalAgentSaveInput = {
  id: string
  label: string
  command: string
  args?: string
  promptInjectionMode: CustomTerminalPromptMode
  env?: Record<string, string | null>
}

function CustomTerminalPromptModeField({
  value,
  onChange,
  disabled = false
}: {
  value: CustomTerminalPromptMode
  onChange: (mode: CustomTerminalPromptMode) => void
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-1.5">
      <Label htmlFor="custom-terminal-prompt-mode" variant="dialog-field">
        {t('settings.agents.customTerminal.form.promptMode', 'Prompt argument')}
      </Label>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (isCustomTerminalPromptMode(next)) {
            onChange(next)
          }
        }}
      >
        <SelectTrigger id="custom-terminal-prompt-mode" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="argv">
            {t('settings.agents.customTerminal.form.promptModeArgv', 'Positional argument')}
          </SelectItem>
          <SelectItem value="flag-prompt-interactive">
            {t(
              'settings.agents.customTerminal.form.promptModeInteractive',
              '--prompt-interactive flag'
            )}
          </SelectItem>
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        {value === 'flag-prompt-interactive'
          ? t(
              'settings.agents.customTerminal.form.promptModeInteractiveHelp',
              'Passes the prompt as --prompt-interactive <text>.'
            )
          : t(
              'settings.agents.customTerminal.form.promptModeArgvHelp',
              'Appends the prompt as the last argument.'
            )}
      </p>
    </div>
  )
}

type CustomTerminalAgentFormProps = {
  entry?: CustomTerminalAgentSummary
  onSave: (input: CustomTerminalAgentSaveInput) => Promise<void>
  onDone: () => void
  onCancel: () => void
  onPendingChange?: (pending: boolean) => void
}

function buildEnvPatch(rows: readonly CustomTerminalEnvRow[]): {
  env?: Record<string, string | null>
  missingName: boolean
} {
  for (const row of rows) {
    if (!row.removed && (!row.saved || row.dirty || row.value.length > 0) && !row.name.trim()) {
      return { missingName: true }
    }
  }
  const envPatch: Record<string, string | null> = Object.create(null)
  for (const row of rows) {
    if (row.saved && row.removed) {
      envPatch[row.name] = null
    }
  }
  for (const row of rows) {
    if (!row.removed && row.dirty && row.name.trim()) {
      envPatch[row.name.trim()] = row.value
    }
  }
  return {
    ...(Object.keys(envPatch).length ? { env: envPatch } : {}),
    missingName: false
  }
}

export function CustomTerminalAgentForm({
  entry,
  onSave,
  onDone,
  onCancel,
  onPendingChange
}: CustomTerminalAgentFormProps): React.JSX.Element {
  const t = useTranslate()
  const [label, setLabel] = useState(entry?.label ?? '')
  const [command, setCommand] = useState(entry?.command ?? '')
  const [args, setArgs] = useState(entry?.args ?? '')
  const [promptInjectionMode, setPromptInjectionMode] = useState<CustomTerminalPromptMode>(
    entry?.promptInjectionMode ?? 'argv'
  )
  const [envRows, setEnvRows] = useState<CustomTerminalEnvRow[]>(() =>
    (entry?.envNames ?? []).map((name, index) => ({
      key: `saved:${index}:${name}`,
      name,
      value: '',
      saved: true,
      dirty: false,
      removed: false
    }))
  )
  const mintedIdRef = useRef<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const updateEnvRow = (key: string, patch: Partial<CustomTerminalEnvRow>): void => {
    setEnvRows((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  const removeEnvRow = (key: string): void => {
    const target = envRows.find((row) => row.key === key)
    if (!target) {
      return
    }
    if (target.saved) {
      updateEnvRow(key, { removed: !target.removed })
    } else {
      setEnvRows((rows) => rows.filter((row) => row.key !== key))
    }
  }

  const addEnvRow = (): void => {
    setEnvRows((rows) => [
      ...rows,
      {
        key: `new:${rows.length}:${Date.now()}`,
        name: '',
        value: '',
        saved: false,
        dirty: true,
        removed: false
      }
    ])
  }

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    setError(null)
    if (!label.trim() || !command.trim()) {
      setError(
        t('settings.agents.customTerminal.form.requiredError', 'Name and command are required.')
      )
      return
    }
    const { env: envPatch, missingName } = buildEnvPatch(envRows)
    if (missingName) {
      setError(
        t(
          'settings.agents.customTerminal.form.envNameRequired',
          'Environment variable name is required.'
        )
      )
      return
    }

    if (!mintedIdRef.current) {
      mintedIdRef.current = entry?.id ?? mintCustomTerminalAgentId()
    }
    setPending(true)
    onPendingChange?.(true)
    try {
      await onSave({
        id: mintedIdRef.current,
        label: label.trim(),
        command: command.trim(),
        ...(args.trim() ? { args: args.trim() } : {}),
        promptInjectionMode,
        ...(envPatch ? { env: envPatch } : {})
      })
      onPendingChange?.(false)
      onDone()
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : t(
              'settings.agents.customTerminal.form.saveFailed',
              'Could not save custom terminal agent.'
            )
      )
      setPending(false)
      onPendingChange?.(false)
    }
  }

  return (
    <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
      <div className="space-y-1.5">
        <Label htmlFor="custom-terminal-name" variant="dialog-field">
          {t('settings.agents.customTerminal.form.name', 'Name')}
        </Label>
        <Input
          id="custom-terminal-name"
          required
          value={label}
          maxLength={80}
          disabled={pending}
          placeholder={t('settings.agents.customTerminal.form.namePlaceholder', 'Team Wrapper')}
          onChange={(event) => setLabel(event.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="custom-terminal-command" variant="dialog-field">
          {t('settings.agents.customTerminal.form.command', 'Command')}
        </Label>
        <Input
          id="custom-terminal-command"
          required
          value={command}
          maxLength={1024}
          disabled={pending}
          placeholder={t(
            'settings.agents.customTerminal.form.commandPlaceholder',
            '/opt/bin/my-agent'
          )}
          onChange={(event) => setCommand(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.agents.customTerminal.form.commandHelp',
            'Program path or executable name on this host, without flags. Flags go in Arguments and variables in Environment.'
          )}
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="custom-terminal-args" variant="dialog-field">
          {t('settings.agents.customTerminal.form.arguments', 'Arguments')}
        </Label>
        <Input
          id="custom-terminal-args"
          value={args}
          maxLength={4096}
          disabled={pending}
          placeholder={t('settings.agents.customTerminal.form.argsPlaceholder', '--profile work')}
          onChange={(event) => setArgs(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.agents.customTerminal.form.argumentsHelp',
            'Default flags appended after Command. Include -- here if your CLI or wrapper needs an option terminator.'
          )}
        </p>
      </div>

      <CustomTerminalPromptModeField
        value={promptInjectionMode}
        onChange={setPromptInjectionMode}
        disabled={pending}
      />

      <CustomTerminalEnvironmentFields
        rows={envRows}
        pending={pending}
        onChangeRow={updateEnvRow}
        onRemoveRow={removeEnvRow}
        onAddRow={addEnvRow}
      />

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={onCancel}>
          {t('settings.agents.customTerminal.form.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={pending}>
          {pending
            ? t('settings.agents.customTerminal.form.saving', 'Saving…')
            : t('settings.agents.customTerminal.form.save', 'Save')}
        </Button>
      </div>
    </form>
  )
}
