import { useId, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  isCodexExternalAppServerSocket,
  isOpenCodeExternalServerUrl,
  type ExternalAgentServerSettings,
  type ExternalAgentServerSettingsMutation
} from '../../../../../../shared/agent-launch/choices/external-agent-server-settings'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { useAgentLaunchFieldWrite } from '../../../agent/launch-settings/use-agent-launch-field-write'

export function externalAgentServerSetting(
  agent: string,
  settings: ExternalAgentServerSettings,
  mutate: (mutation: ExternalAgentServerSettingsMutation) => Promise<void>
): React.JSX.Element | undefined {
  if (agent === 'codex' && settings.codexExternalAppServerSocket !== undefined) {
    return (
      <ExternalAgentServerSetting
        agent={agent}
        value={settings.codexExternalAppServerSocket}
        onSave={(value) => mutate({ type: 'codex-external-app-server', value })}
      />
    )
  }
  if (agent === 'opencode' && settings.openCodeExternalServerUrl !== undefined) {
    return (
      <ExternalAgentServerSetting
        agent={agent}
        value={settings.openCodeExternalServerUrl}
        onSave={(value) => mutate({ type: 'opencode-external-server', value })}
      />
    )
  }
  return undefined
}

function ExternalAgentServerSetting({
  agent,
  value,
  onSave
}: {
  agent: 'codex' | 'opencode'
  value: string | null
  onSave: (value: string | null) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [draft, setDraft] = useState<string>()
  const { pending, write } = useAgentLaunchFieldWrite()
  const current = draft ?? value ?? ''
  const next = current.trim() || null
  const changed = next !== value
  const codex = agent === 'codex'
  const valid =
    next === null ||
    (codex ? isCodexExternalAppServerSocket(next) : isOpenCodeExternalServerUrl(next))
  const label = codex
    ? t('settings.agents.codexExternalServer.label', 'Codex Chat app-server socket')
    : t('settings.agents.openCodeExternalServer.label', 'OpenCode Chat server URL')
  const description = codex
    ? t(
        'settings.agents.codexExternalServer.description',
        'Use unix:// for the default Codex socket, or unix:///absolute/path for a custom socket. Clear the field to let Orca start its own server.'
      )
    : t(
        'settings.agents.openCodeExternalServer.description',
        'Use the HTTP or HTTPS URL of an existing OpenCode server. Clear the field to let Orca start its own server.'
      )
  const error = codex
    ? t(
        'settings.agents.codexExternalServer.invalid',
        'Enter unix:// or a unix:// socket with an absolute path.'
      )
    : t(
        'settings.agents.openCodeExternalServer.invalid',
        'Enter an HTTP or HTTPS URL without credentials, a query, or a fragment.'
      )
  const save = (): void => {
    if (changed && valid && !pending) {
      write(
        next ?? '',
        () => onSave(next),
        () => setDraft(undefined)
      )
    }
  }
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          className="h-7"
          variant="code"
          value={current}
          readOnly={pending}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!valid}
          aria-describedby={`${id}-description`}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              save()
            }
          }}
        />
        <Button type="button" size="xs" disabled={!changed || !valid || pending} onClick={save}>
          {t('settings.agents.save', 'Save')}
        </Button>
      </div>
      <p
        id={`${id}-description`}
        className={valid ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'}
      >
        {valid ? description : error}
      </p>
    </div>
  )
}
