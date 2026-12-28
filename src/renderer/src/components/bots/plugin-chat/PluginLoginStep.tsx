// @protected-copy: drawn inside the security-surface setup dialog
import React, { useId, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useFieldError, useSubmitAttempt } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  ConnectorPluginApp,
  ConnectorPluginRefusal
} from '#shared/connector-bot-plugin-contract'
import { ConnectorSetupHeader } from '../connectors/connector-connect-parts'
import { pluginNotRunning, pluginSays } from './bot-plugin-card-face'
import { PLUGIN_BRAND } from './plugin-setup-request'

function refusalLine(
  reason: ConnectorPluginRefusal['reason'],
  { name: service, pluginKey }: ConnectorPluginApp,
  t: Translate
): string {
  switch (reason) {
    case 'signed-out':
      return t('bots.pluginChat.loginRejected', '{{service}} didn’t accept that login.', {
        service
      })
    case 'other-bot':
      return t('bots.pluginChat.otherAccount', 'That login belongs to another account.')
    case 'in-use':
      return t(
        'bots.lark.error.appAlreadyLinkedLocal',
        'This {{service}} app is already connected on this computer. Disconnect it first, or use a separate app.',
        { service }
      )
    case 'plugin-stopped':
      return pluginNotRunning(pluginKey, t)
    case 'blocked':
    case 'busy':
    case 'failed':
    case 'gone':
    case 'not-saved':
      return t('bots.lark.error.manualGeneric', 'Could not connect to {{service}}. Try again.', {
        service
      })
  }
}

function LoginField(p: {
  field: ConnectorPluginApp['fields'][number]
  value: string
  missing: boolean
  busy: boolean
  first: boolean
  onChange: (value: string) => void
}): React.JSX.Element {
  const id = useId()
  const { title, description, secret } = p.field
  const missing = useFieldError(p.missing)
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{title}</Label>
      <Input
        id={id}
        autoFocus={p.first}
        type={secret ? 'password' : 'text'}
        autoComplete="off"
        spellCheck={false}
        disabled={p.busy}
        {...missing.props}
        value={p.value}
        onChange={(event) => p.onChange(event.target.value)}
      />
      {missing.hint}
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
    </div>
  )
}

/** What the plugin asks for, in its own words. */
export function PluginLoginStep(p: {
  app: ConnectorPluginApp
  title: string
  refusal: ConnectorPluginRefusal | null
  busy: boolean
  onEdit: () => void
  onSubmit: (login: Record<string, string>) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { fields } = p.app
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [attempted, setAttempted] = useSubmitAttempt()
  // A secret goes as it was typed, as spaces can belong to it.
  const login = Object.fromEntries(
    fields.map(({ key, secret }) => [key, secret ? (typed[key] ?? '') : (typed[key] ?? '').trim()])
  )
  return (
    <>
      <ConnectorSetupHeader connector={PLUGIN_BRAND} title={p.title} intro="" />
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          setAttempted(true)
          if (!p.busy && Object.values(login).every(Boolean)) {
            p.onSubmit(login)
          }
        }}
      >
        {fields.map((field, index) => (
          <LoginField
            key={field.key}
            field={field}
            value={typed[field.key] ?? ''}
            busy={p.busy}
            first={index === 0}
            missing={attempted && !login[field.key]}
            onChange={(value) => {
              setTyped((before) => ({ ...before, [field.key]: value }))
              p.onEdit()
            }}
          />
        ))}
        {p.refusal ? (
          <div role="status" className="text-xs break-words text-destructive">
            <p>{refusalLine(p.refusal.reason, p.app, t)}</p>
            {p.refusal.message ? <p>{pluginSays(p.app.name, p.refusal.message, t)}</p> : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={p.onClose}>
            {t('bots.telegram.setup.cancel', 'Cancel')}
          </Button>
          <Button type="submit" disabled={p.busy}>
            {p.busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {p.busy
              ? t('bots.telegram.setup.checking', 'Checking…')
              : t('bots.telegram.setup.connect', 'Connect')}
          </Button>
        </DialogFooter>
      </form>
    </>
  )
}
