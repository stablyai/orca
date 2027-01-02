// @protected-copy: drawn inside the security-surface setup dialog
import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import React from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { larkAppOfKey } from '#shared/connector-bot-lark-contract'
import { BotHowToAsk } from '../connectors/BotHowToAsk'
import { LarkErrorAlert, type LarkStepCommon } from './BotLarkSetupSteps'
import { useLarkAddressError } from './LarkServerAddressField'
import { larkAppSettingsUrl, type LarkSetupStep } from './lark-setup-step'

/** A new App Secret for a connected app. */
export function LarkUpdateCredentialsStep(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'manual' }>
    appId: string
    secret: string
    onSecret: (secret: string) => void
    onConnect: (appId: string, appSecret: string) => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const { appId, serverAddress } = larkAppOfKey(p.appId)
  const [attempted, setAttempted] = useSubmitAttempt()
  const secretError = useFieldError(attempted && !p.secret.trim())
  const addressError = useLarkAddressError(serverAddress, { ...p, error: p.step.error })
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        setAttempted(true)
        const secret = p.secret.trim()
        if (!p.busy && secret) {
          p.onConnect(p.appId, secret)
        }
      }}
    >
      <div className="space-y-3">
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          <Button
            type="button"
            variant="link"
            size="inlineText"
            onClick={() => openAppHttpLink(larkAppSettingsUrl(p.step.region, p.appId))}
          >
            {t('bots.lark.manual.devConsole', 'Open {{service}} Developer Console', p)}
            <ExternalLink className="size-3" />
          </Button>{' '}
          <BotHowToAsk
            text={t(
              'bots.lark.manual.updateSecretTail',
              '→ <strong>Credentials & Basic Info</strong>, then paste the new <strong>App Secret</strong> below. To use a different app, remove this connector and set it up again.'
            )}
          />
        </p>
        <div className="grid grid-cols-2 gap-2.5 text-foreground">
          <div className="space-y-1">
            <Label htmlFor="lark-app-id">{t('bots.lark.manual.appId', 'App ID')}</Label>
            <Input id="lark-app-id" value={appId} readOnly disabled />
          </div>
          <div className="space-y-1">
            <Label htmlFor="lark-app-secret">{t('bots.lark.manual.appSecret', 'App Secret')}</Label>
            <Input
              id="lark-app-secret"
              type="password"
              autoFocus
              {...secretError.props}
              value={p.secret}
              onChange={(e) => p.onSecret(e.target.value)}
              placeholder={t('bots.lark.manual.secretPlaceholder', 'Paste App Secret')}
              autoComplete="off"
            />
            {secretError.hint}
          </div>
        </div>
        {serverAddress ? (
          <p className="text-xs break-all text-muted-foreground">
            {t('bots.lark.manual.serverOf', '{{service}} address: {{address}}', {
              service: p.service,
              address: serverAddress
            })}
          </p>
        ) : null}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t('bots.lark.manual.updateStorageNote', 'Stored on {{host}}. Never sent to Orca Cloud.', {
          host: p.hostLabel
        })}
      </p>
      {addressError ? (
        <p role="alert" className="text-sm text-destructive">
          {addressError}
        </p>
      ) : null}
      <LarkErrorAlert
        error={addressError ? null : p.step.error}
        service={p.service}
        hostLabel={p.hostLabel}
        manual
      />
      <DialogFooter className="items-center">
        <Button type="button" variant="ghost" onClick={p.onClose}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button type="submit" disabled={p.busy}>
          {p.busy && <Loader2 className="size-3.5 animate-spin" />}
          {t('bots.lark.manual.saveAndReconnect', 'Save & reconnect')}
        </Button>
      </DialogFooter>
    </form>
  )
}
