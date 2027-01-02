// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  ConnectorPluginApp,
  ConnectorPluginRefusal
} from '#shared/connector-bot-plugin-contract'
import { ConnectorSetupHeader } from '../connectors/connector-connect-parts'
import { pluginNotRunning, pluginSays } from './bot-plugin-card-face'
import { PLUGIN_BRAND } from './plugin-setup-request'
import { PluginFieldsForm } from './PluginFieldsForm'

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

/** What the plugin asks for, in its own words. */
export function PluginLoginStep(p: {
  app: ConnectorPluginApp
  title: string
  refusal: ConnectorPluginRefusal | null
  busy: boolean
  /** What was typed for the try before. */
  initial: Record<string, string>
  saved?: Record<string, string>
  onUnsavedChange: (unsaved: boolean) => void
  onEdit: () => void
  onSubmit: (login: Record<string, string>) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <ConnectorSetupHeader connector={PLUGIN_BRAND} title={p.title} intro="" />
      <PluginFieldsForm
        fields={p.app.fields}
        busy={p.busy}
        initial={p.initial}
        saved={p.saved}
        onUnsavedChange={p.onUnsavedChange}
        onEdit={p.onEdit}
        onSubmit={p.onSubmit}
      >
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
      </PluginFieldsForm>
    </>
  )
}
