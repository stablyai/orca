// @protected-copy: drawn inside the security-surface setup dialog
import React, { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import type { LarkRegion } from '../../../../../shared/connector-bot-lark-contract'
import { AttentionDot } from '../AttentionDot'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { ConnectWaiting } from '../connector-connect-parts'
import { CopyFieldRow, RegionPicker } from './BotLarkSetupSteps'
import {
  larkAdminApprovalUrl,
  larkDeveloperConsoleUrl,
  larkManualPermissionsJson,
  type LarkSetupStep
} from './lark-setup-step'

export function LarkPendingAdminStep(p: {
  botName: string
  step: Extract<LarkSetupStep, { kind: 'pending-admin' }>
  busy: boolean
  onCheckAgain: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const service =
    p.step.region === 'feishu'
      ? t('bots.lark.service.feishu', 'Feishu')
      : t('bots.lark.service.lark', 'Lark')
  const org = p.step.app.tenantName ?? service
  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed">
        {t(
          'bots.lark.setup.pendingBody',
          '{{org}} requires a {{service}} admin to approve {{name}}’s group-message permission before it can read unmentioned thread replies.',
          { org, service, name: p.botName }
        )}
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        <BotHowToAsk
          text={t(
            'bots.lark.setup.pendingDetail',
            'Direct messages and <code>@{{name}}</code> mentions work once the app is enabled. Follow-ups without <code>@{{name}}</code> start automatically once an admin approves.',
            { name: p.botName, ...HOW_TO_ASK_ESCAPED }
          )}
        />
      </p>
      <div className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status">
        <AttentionDot />
        <span>
          {t('bots.lark.setup.pendingStatus', 'Waiting for approval in {{org}}…', { org })}
        </span>
      </div>
      <CopyFieldRow
        text={larkAdminApprovalUrl(p.step.region, p.step.app.appId)}
        label={t('bots.lark.setup.copyAdminLink', 'Copy admin approval link')}
      />
      {p.step.error ? (
        <p role="alert" className="text-sm text-destructive">
          {p.step.error}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        <Button disabled={p.busy} onClick={p.onCheckAgain}>
          {p.busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('bots.lark.setup.checkAgain', 'Check again')}
        </Button>
      </DialogFooter>
    </div>
  )
}

export function LarkManualStep(p: {
  botName: string
  hostLabel: string
  step: Extract<LarkSetupStep, { kind: 'manual' }>
  busy: boolean
  onPickRegion: (region: LarkRegion) => void
  onConnect: (appId: string, appSecret: string) => void
  onUseQr: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [appId, setAppId] = useState('')
  const [appSecret, setAppSecret] = useState('')
  const service =
    p.step.region === 'feishu'
      ? t('bots.lark.service.feishu', 'Feishu')
      : t('bots.lark.service.lark', 'Lark')
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        p.onConnect(appId.trim(), appSecret.trim())
      }}
    >
      <RegionPicker region={p.step.region} onPick={p.onPickRegion} />
      <ol className="list-decimal space-y-2.5 pl-4 text-[13px] leading-relaxed text-muted-foreground">
        <li>
          <Button
            type="button"
            variant="link"
            size="inlineText"
            onClick={() => void window.api.shell.openUrl(larkDeveloperConsoleUrl(p.step.region))}
          >
            {t(
              'bots.lark.manual.step1',
              'Open {{service}} Developer Console and create a Custom App named {{name}}.',
              { service, name: p.botName }
            )}
          </Button>
        </li>
        <li className="space-y-1.5">
          <span>
            {t('bots.lark.manual.step2', 'Enable Bot and batch-import permissions JSON:')}
          </span>
          <CopyFieldRow
            text={larkManualPermissionsJson()}
            label={t('bots.lark.manual.copyPermissions', 'Copy permissions JSON')}
          />
        </li>
        <li>
          <BotHowToAsk
            text={t(
              'bots.lark.manual.step3',
              'In Events & Callbacks, choose Long Connection, add <code>im.message.receive_v1</code> and <code>card.action.trigger</code>, then publish a version.',
              HOW_TO_ASK_ESCAPED
            )}
          />
        </li>
      </ol>
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1">
          <Label htmlFor="lark-app-id">{t('bots.lark.manual.appId', 'App ID')}</Label>
          <Input
            id="lark-app-id"
            value={appId}
            onChange={(e) => setAppId(e.target.value)}
            placeholder={t('bots.lark.manual.appIdPlaceholder', 'cli_…')}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="lark-app-secret">{t('bots.lark.manual.appSecret', 'App Secret')}</Label>
          <Input
            id="lark-app-secret"
            type="password"
            value={appSecret}
            onChange={(e) => setAppSecret(e.target.value)}
            placeholder={t('bots.lark.manual.secretPlaceholder', 'Paste App Secret')}
            autoComplete="off"
          />
        </div>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t(
          'bots.lark.manual.storageNote',
          'Stored encrypted on {{host}}. Never sent to Orca Cloud. If Orca cannot read the app owner automatically, it shows a 6-digit code to DM {{name}}.',
          { host: p.hostLabel, name: p.botName }
        )}
      </p>
      {p.step.error ? (
        <p role="alert" className="text-sm text-destructive">
          {p.step.error}
        </p>
      ) : null}
      <DialogFooter className="items-center">
        <Button
          type="button"
          variant="link-muted"
          size="inlineText"
          className="mr-auto"
          onClick={p.onUseQr}
        >
          {t('bots.lark.setup.useQrInstead', 'Use QR code instead')}
        </Button>
        <Button type="button" variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        <Button type="submit" disabled={p.busy || !appId.trim() || !appSecret.trim()}>
          {p.busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('bots.lark.manual.connect', 'Connect')}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function LarkPairingStep(p: {
  botName: string
  step: Extract<LarkSetupStep, { kind: 'pairing' }>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const service =
    p.step.region === 'feishu'
      ? t('bots.lark.service.feishu', 'Feishu')
      : t('bots.lark.service.lark', 'Lark')
  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed">
        {t(
          'bots.lark.manual.pairingPrompt',
          'Send this 6-digit code in a direct message to {{name}} in {{service}} so Orca knows you own the app.',
          { name: p.botName, service }
        )}
      </p>
      <CopyFieldRow
        text={p.step.pairingCode}
        label={t('bots.lark.manual.copyPairingCode', 'Copy pairing code')}
      />
      <ConnectWaiting
        label={t('bots.lark.manual.waitingPairing', 'Waiting for code from {{service}}…', {
          service
        })}
        onCancel={p.onClose}
      />
    </div>
  )
}
