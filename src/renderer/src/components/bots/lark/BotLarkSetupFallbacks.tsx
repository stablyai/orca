// @protected-copy: drawn inside the security-surface setup dialog
import React, { useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { LarkRegion } from '../../../../../shared/connector-bot-lark-contract'
import { AttentionDot } from '../AttentionDot'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { ConnectWaiting } from '../connector-connect-parts'
import {
  CopyFieldRow,
  LarkErrorAlert,
  larkService,
  RegionPicker,
  type LarkStepCommon
} from './BotLarkSetupSteps'
import {
  formatLarkPairingCommand,
  larkAdminApprovalUrl,
  larkDeveloperConsoleUrl,
  larkManualPermissionsJson,
  type LarkSetupStep
} from './lark-setup-step'

export function LarkPendingAdminStep(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'pending-admin' }>
    onCheckAgain: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const service = larkService(t, p.step.region)
  const org = p.step.app.tenantName || t('bots.lark.setup.yourOrg', 'Your organization')
  const body = t(
    'bots.lark.setup.pendingBody',
    '{{org}} requires a {{service}} admin to approve {{name}}’s group-message permission before it can read unmentioned thread replies.',
    { org, service, name: p.botName }
  )
  const detail = t(
    'bots.lark.setup.pendingDetail',
    'Direct messages and <code>@{{name}}</code> mentions work once the app is enabled. Follow-ups without <code>@{{name}}</code> start automatically once an admin approves.',
    { name: p.botName, ...HOW_TO_ASK_ESCAPED }
  )
  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed">{body}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        <BotHowToAsk text={detail} />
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
      <LarkErrorAlert error={p.step.error} service={service} />
      <DialogFooter>
        <Button variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        <Button autoFocus disabled={p.busy} onClick={p.onCheckAgain}>
          {p.busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('bots.lark.setup.checkAgain', 'Check again')}
        </Button>
      </DialogFooter>
    </div>
  )
}

export function LarkManualStep(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'manual' }>
    onPickRegion: (region: LarkRegion) => void
    onConnect: (appId: string, appSecret: string) => void
    onUseQr: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const [fields, setFields] = useState({ appId: '', appSecret: '' })
  const service = larkService(t, p.step.region)
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        p.onConnect(fields.appId.trim(), fields.appSecret.trim())
      }}
    >
      <RegionPicker region={p.step.region} onPick={p.onPickRegion} />
      <ol className="list-decimal space-y-2.5 pl-4 text-[13px] leading-relaxed text-muted-foreground">
        <li>
          {t('bots.lark.manual.step1Open', 'Open')}{' '}
          <Button
            type="button"
            variant="link"
            size="inlineText"
            onClick={() => openAppHttpLink(larkDeveloperConsoleUrl(p.step.region))}
          >
            {t('bots.lark.manual.devConsole', '{{service}} Developer Console', { service })}
            <ExternalLink className="size-3" />
          </Button>{' '}
          <BotHowToAsk
            text={t(
              'bots.lark.manual.step1Tail',
              'and create a Custom App named <strong>{{name}}</strong>.',
              { name: p.botName, ...HOW_TO_ASK_ESCAPED }
            )}
          />
        </li>
        <li className="space-y-1.5">
          <BotHowToAsk
            text={t(
              'bots.lark.manual.step2',
              'Enable <strong>Bot</strong> and batch-import permissions JSON:'
            )}
          />
          <CopyFieldRow
            text={larkManualPermissionsJson()}
            label={t('bots.lark.manual.copyPermissions', 'Copy permissions JSON')}
          />
        </li>
        <li>
          <BotHowToAsk
            text={t(
              'bots.lark.manual.step3',
              'In <strong>Events & Callbacks</strong>, choose <strong>Long Connection</strong>, add <code>im.message.receive_v1</code> and <code>card.action.trigger</code>, then publish a version.',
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
            value={fields.appId}
            onChange={(e) => setFields((f) => ({ ...f, appId: e.target.value }))}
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
            value={fields.appSecret}
            onChange={(e) => setFields((f) => ({ ...f, appSecret: e.target.value }))}
            placeholder={t('bots.lark.manual.secretPlaceholder', 'Paste App Secret')}
            autoComplete="off"
          />
        </div>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t(
          'bots.lark.manual.storageNote',
          'Stored encrypted on {{host}}. Never sent to Orca Cloud. If Orca cannot read the app owner automatically, it shows a pairing message to DM {{name}}.',
          { host: p.hostLabel, name: p.botName }
        )}
      </p>
      <LarkErrorAlert error={p.step.error} service={service} />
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
        <Button type="submit" disabled={p.busy || !fields.appId.trim() || !fields.appSecret.trim()}>
          {p.busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('bots.lark.manual.connect', 'Connect')}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function LarkPairingStep(
  p: LarkStepCommon & { step: Extract<LarkSetupStep, { kind: 'pairing' }> }
): React.JSX.Element {
  const t = useTranslate()
  const service = larkService(t, p.step.region)
  const prompt = t(
    'bots.lark.manual.pairingPrompt',
    'Send this message in a direct message to {{name}} in {{service}} so Orca knows you own the app.',
    { name: p.botName, service }
  )
  const waiting = t('bots.lark.manual.waitingPairing', 'Waiting for code from {{service}}…', {
    service
  })
  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed">{prompt}</p>
      <CopyFieldRow
        text={formatLarkPairingCommand(p.step.pairingCode)}
        label={t('bots.lark.manual.copyPairingCode', 'Copy pairing message')}
      />
      <ConnectWaiting label={waiting} onCancel={p.onClose} />
    </div>
  )
}
