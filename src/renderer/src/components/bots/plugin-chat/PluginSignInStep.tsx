// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { ConnectorPluginSignIn } from '#shared/connector-bot-plugin-contract'
import { ConnectorSetupHeader } from '../connectors/connector-connect-parts'
import { ConnectorSetupCode } from '../connectors/ConnectorClaimStep'
import { ConnectorQrFrame } from '../connectors/ConnectorQrStep'
import { PluginFieldsForm } from './PluginFieldsForm'
import { PLUGIN_BRAND } from './plugin-setup-request'

/** What the plugin shows and asks while somebody signs in. */
export function PluginSignInStep(p: {
  service: string
  title: string
  signIn: ConnectorPluginSignIn
  onUnsavedChange: (unsaved: boolean) => void
  onAnswer: (ask: string, typed: Record<string, string>) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { step = {}, ask } = p.signIn
  const { qr, link, code, text } = step
  const isOver = step.leftMs === 0
  return (
    <>
      <ConnectorSetupHeader connector={PLUGIN_BRAND} title={p.title} intro="" />
      <PluginFieldsForm
        key={ask?.id}
        fields={ask?.fields ?? []}
        busy={!ask}
        onUnsavedChange={p.onUnsavedChange}
        onSubmit={(typed) => ask && p.onAnswer(ask.id, typed)}
        above={
          <div className="flex flex-col items-start gap-3">
            {text ? <p className="text-sm break-words text-muted-foreground">{text}</p> : null}
            {qr ? (
              <div className="self-center">
                <ConnectorQrFrame
                  value={qr}
                  label={t('bots.lark.setup.step2Title', 'Scan QR code in {{service}}', {
                    service: p.service
                  })}
                  inactive={isOver}
                />
              </div>
            ) : null}
            {code && !isOver ? <ConnectorSetupCode code={code} /> : null}
            {link && !isOver ? (
              <ButtonGroup>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => openAppHttpLink(link, { destination: 'system' })}
                >
                  {t('bots.lark.setup.openInBrowser', 'Open in browser')}
                  <ExternalLink className="size-3.5" />
                </Button>
                <CopyTextButton
                  text={link}
                  label={t('bots.lark.setup.copyLink', 'Copy link')}
                  variant="outline"
                  size="icon"
                />
              </ButtonGroup>
            ) : null}
            {isOver || !ask ? (
              <p
                role="status"
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              >
                {isOver ? null : <Loader2 className="size-3 animate-spin" />}
                <span>
                  {isOver
                    ? qr || code
                      ? t('bots.pluginChat.codeExpired', 'Code expired.')
                      : t('bots.lark.setup.linkExpired', 'Link expired.')
                    : t('settings.linkedAccounts.waiting', 'Waiting for {{service}}…', {
                        service: p.service
                      })}
                </span>
              </p>
            ) : null}
          </div>
        }
      >
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={p.onClose}>
            {t('bots.telegram.setup.cancel', 'Cancel')}
          </Button>
          {ask ? <Button type="submit">{t('bots.cloudSignIn.continue', 'Continue')}</Button> : null}
        </DialogFooter>
      </PluginFieldsForm>
    </>
  )
}
