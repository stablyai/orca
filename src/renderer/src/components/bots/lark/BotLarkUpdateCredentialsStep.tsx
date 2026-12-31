// @protected-copy: drawn inside the security-surface setup dialog
import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import React, { useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { botMcpAppHost } from '#shared/bots/connectors/bot-mcp-apps'
import { BotHowToAsk } from '../connectors/BotHowToAsk'
import type { LarkManualDraft } from './BotLarkManualSteps'
import { LarkErrorAlert, type LarkStepCommon } from './BotLarkSetupSteps'
import { isLarkAddressError, LarkServerAddressField } from './LarkServerAddressField'
import { larkAppSettingsUrl, type LarkSetupStep } from './lark-setup-step'

/** A new App Secret for a connected app, and a new address when it is on a company's own server. */
export function LarkUpdateCredentialsStep(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'manual' }>
    appId: string
    savedAddress?: string
    draft: LarkManualDraft
    onDraft: (patch: Partial<LarkManualDraft>) => void
    onConnect: (appId: string, appSecret: string, serverAddress?: string) => void
    onClearError: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const { draft } = p
  const [attempted, setAttempted] = useSubmitAttempt()
  const [addressInvalid, setAddressInvalid] = useState(false)
  const secretError = useFieldError(attempted && !draft.appSecret.trim())
  const serverAddress = p.savedAddress ? botMcpAppHost(draft.address) || undefined : undefined
  const edit = (patch: Partial<LarkManualDraft>): void => {
    p.onDraft(patch)
    setAddressInvalid(false)
    if (p.step.error) {
      p.onClearError()
    }
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        setAttempted(true)
        const badAddress = Boolean(p.savedAddress) && !serverAddress
        setAddressInvalid(badAddress)
        if (badAddress) {
          p.onDraft({ advancedOpen: true })
        }
        const secret = draft.appSecret.trim()
        if (!p.busy && !badAddress && secret) {
          p.onConnect(p.appId, secret, serverAddress)
        }
      }}
    >
      <div className="space-y-3">
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          <Button
            type="button"
            variant="link"
            size="inlineText"
            onClick={() =>
              openAppHttpLink(
                larkAppSettingsUrl({
                  region: p.step.region,
                  appId: p.appId,
                  serverAddress: serverAddress ?? p.savedAddress
                })
              )
            }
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
            <Input id="lark-app-id" value={p.appId} readOnly disabled />
          </div>
          <div className="space-y-1">
            <Label htmlFor="lark-app-secret">{t('bots.lark.manual.appSecret', 'App Secret')}</Label>
            <Input
              id="lark-app-secret"
              type="password"
              autoFocus
              {...secretError.props}
              value={draft.appSecret}
              onChange={(e) => edit({ appSecret: e.target.value })}
              placeholder={t('bots.lark.manual.secretPlaceholder', 'Paste App Secret')}
              autoComplete="off"
            />
            {secretError.hint}
          </div>
        </div>
        {p.savedAddress ? (
          <LarkServerAddressField
            service={p.service}
            region={p.step.region}
            hostLabel={p.hostLabel}
            supported
            saved
            invalid={addressInvalid}
            error={p.step.error}
            value={draft.address}
            onValue={(address) => edit({ address })}
            expanded={draft.advancedOpen}
            onExpanded={(advancedOpen) => p.onDraft({ advancedOpen })}
          />
        ) : null}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t('bots.lark.manual.updateStorageNote', 'Stored on {{host}}. Never sent to Orca Cloud.', {
          host: p.hostLabel
        })}
      </p>
      <LarkErrorAlert
        error={
          p.savedAddress && isLarkAddressError(draft.address, p.step.error) ? null : p.step.error
        }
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
