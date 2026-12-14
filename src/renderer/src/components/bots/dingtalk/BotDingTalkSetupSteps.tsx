// @protected-copy: drawn inside the security-surface setup dialog
import React, { useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { DINGTALK_DEVELOPER_CONSOLE_URL } from '../../../../../shared/connector-bot-dingtalk-contract'
import { AttentionDot } from '../AttentionDot'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { formatQrCountdown } from '../connector-qr-countdown'
import { ConnectorQrStep } from '../ConnectorQrStep'
import { CopyFieldRow } from '../lark/BotLarkSetupSteps'
import {
  DINGTALK_SETUP_ERR,
  formatDingTalkPairingCommand,
  type DingTalkSetupStep
} from './dingtalk-setup-step'

export type DingTalkStepCommon = {
  botName: string
  hostLabel: string
  busy: boolean
  onClose: () => void
}

export function DingTalkErrorAlert({ error }: { error: string | null }): React.JSX.Element | null {
  const t = useTranslate()
  if (!error) {
    return null
  }
  return (
    <p role="alert" className="text-sm text-destructive">
      {error === DINGTALK_SETUP_ERR.invalidCredentials
        ? t(
            'bots.dingtalk.error.invalidCredentials',
            'DingTalk did not accept those credentials. Check the Client ID and Client Secret.'
          )
        : error === DINGTALK_SETUP_ERR.alreadyLinked
          ? t(
              'bots.dingtalk.error.alreadyLinked',
              'Another agent already uses this robot. Remove it there first.'
            )
          : error === DINGTALK_SETUP_ERR.denied
            ? t(
                'bots.dingtalk.error.denied',
                'Creation was cancelled in DingTalk. Scan again or set up manually.'
              )
            : t(
                'bots.dingtalk.error.generic',
                'Could not connect to DingTalk. Try again or set up manually.'
              )}
    </p>
  )
}

export function DingTalkStartStep(
  p: DingTalkStepCommon & { error: string | null; onShowQr: () => void; onManual: () => void }
): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-[18px]">
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        {t(
          'bots.dingtalk.setup.startLead',
          'Scan a QR code with DingTalk to create a robot for {{name}} in your organization, or connect a robot you already have.',
          { name: p.botName }
        )}
      </p>
      <DingTalkErrorAlert error={p.error} />
      <DialogFooter className="items-center">
        <Button variant="link-muted" size="inlineText" className="mr-auto" onClick={p.onManual}>
          {t('bots.dingtalk.setup.useExisting', 'Use an existing robot')}
        </Button>
        <Button variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        <Button disabled={p.busy} onClick={p.onShowQr}>
          {p.busy && <Loader2 className="size-3.5 animate-spin" />}
          {t('bots.dingtalk.setup.showQr', 'Show QR code')}
        </Button>
      </DialogFooter>
    </div>
  )
}

export function DingTalkQrStep(
  p: DingTalkStepCommon & {
    step: Extract<DingTalkSetupStep, { kind: 'qr' }>
    remainingMs: number
    onShowQr: () => void
    onManual: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const qrUrl = p.step.session.verificationUriComplete
  const expired = p.step.expired || p.remainingMs <= 0
  const dead = expired || p.step.error !== null
  const countdown = dead ? null : formatQrCountdown(p.remainingMs)
  const retry = (
    <Button type="button" variant="link" size="inlineText" disabled={p.busy} onClick={p.onShowQr}>
      {t('bots.dingtalk.setup.getNewCode', 'Get a new code')}
    </Button>
  )
  const status = p.step.error ? (
    <p role="alert" className="text-xs text-destructive">
      {p.step.error === DINGTALK_SETUP_ERR.denied
        ? t('bots.dingtalk.error.qrDenied', 'Creation was cancelled in DingTalk.')
        : t('bots.dingtalk.error.qrGeneric', 'Could not connect to DingTalk.')}{' '}
      {retry}
    </p>
  ) : expired ? (
    <p role="status" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span>{t('bots.dingtalk.setup.linkExpired', 'Code expired.')}</span>
      {retry}
    </p>
  ) : (
    <p role="status" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Loader2 className="size-3 animate-spin" />
      <span>
        {countdown
          ? t('bots.dingtalk.setup.waitingCountdown', 'Waiting for scan · expires in {{time}}', {
              time: countdown
            })
          : t('bots.dingtalk.setup.waitingShort', 'Waiting for scan…')}
      </span>
    </p>
  )
  return (
    <ConnectorQrStep
      qrValue={qrUrl}
      qrLabel={t('bots.dingtalk.setup.qrTitle', 'Scan QR code in DingTalk')}
      inactive={dead}
      lead={t(
        'bots.dingtalk.setup.scanLead',
        'Scan with the DingTalk app and confirm to create the robot, or open the link in your browser.'
      )}
      status={status}
      alternative={{
        label: t('bots.dingtalk.setup.useExisting', 'Use an existing robot'),
        onClick: p.onManual
      }}
      activeLink={dead ? '' : qrUrl}
      openLabel={t('bots.dingtalk.setup.openInBrowser', 'Open in browser')}
      onOpenLink={openAppHttpLink}
      copyLabel={t('bots.dingtalk.setup.copyLink', 'Copy link')}
      closeLabel={t('bots.discord.setup.close', 'Close')}
      onClose={p.onClose}
    />
  )
}

export function DingTalkManualStep(
  p: DingTalkStepCommon & {
    error: string | null
    replaceClientId?: string
    onConnect: (clientId: string, clientSecret: string) => void
    onBack: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const isUpdate = Boolean(p.replaceClientId)
  const [clientId, setClientId] = useState(p.replaceClientId ?? '')
  const [secret, setSecret] = useState('')
  const id = (p.replaceClientId ?? clientId).trim()
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        p.onConnect(id, secret.trim())
      }}
    >
      {!isUpdate && (
        <ol className="list-decimal space-y-2.5 pl-4 text-[13px] leading-relaxed text-muted-foreground">
          <li>
            <Button
              type="button"
              variant="link"
              size="inlineText"
              onClick={() => openAppHttpLink(DINGTALK_DEVELOPER_CONSOLE_URL)}
            >
              {t('bots.dingtalk.manual.devConsole', 'Open the DingTalk Developer Console')}
              <ExternalLink className="size-3" />
            </Button>{' '}
            <BotHowToAsk
              text={t(
                'bots.dingtalk.manual.step1Tail',
                'and open your robot’s app, or create an internal app with a <strong>Robot</strong>.'
              )}
            />
          </li>
          <li>
            <BotHowToAsk
              text={t(
                'bots.dingtalk.manual.step2',
                'Set the robot’s message receiving mode to <strong>Stream</strong>, grant robot messaging and AI card permissions, and publish a version.'
              )}
            />
          </li>
          <li>
            <BotHowToAsk
              text={t(
                'bots.dingtalk.manual.step3',
                'From <strong>Credentials & Basic Info</strong>, paste the <strong>Client ID</strong> (AppKey) and <strong>Client Secret</strong> (AppSecret).'
              )}
            />
          </li>
        </ol>
      )}
      <div className="grid grid-cols-2 gap-2.5 text-foreground">
        <div className="space-y-1">
          <Label htmlFor="dingtalk-client-id">
            {t('bots.dingtalk.manual.clientId', 'Client ID')}
          </Label>
          <Input
            id="dingtalk-client-id"
            value={p.replaceClientId ?? clientId}
            readOnly={isUpdate}
            disabled={isUpdate}
            onChange={(e) => setClientId(e.target.value)}
            placeholder={t('bots.dingtalk.manual.clientIdPlaceholder', 'ding…')}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="dingtalk-client-secret">
            {t('bots.dingtalk.manual.clientSecret', 'Client Secret')}
          </Label>
          <Input
            id="dingtalk-client-secret"
            type="password"
            autoFocus={isUpdate}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={t('bots.dingtalk.manual.secretPlaceholder', 'Paste Client Secret')}
            autoComplete="off"
          />
        </div>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t(
          'bots.dingtalk.manual.digitalEmployee',
          'A digital employee backed by a robot connects the same way, with its robot’s Client ID and Secret. Use a robot no other app is connected to: DingTalk splits its messages between connections.'
        )}
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t('bots.dingtalk.manual.storageNote', 'Stored on {{host}}. Never sent to Orca Cloud.', {
          host: p.hostLabel
        })}
      </p>
      <DingTalkErrorAlert error={p.error} />
      <DialogFooter className="items-center">
        {!isUpdate && (
          <Button
            type="button"
            variant="link-muted"
            size="inlineText"
            className="mr-auto"
            onClick={p.onBack}
          >
            {t('bots.dingtalk.setup.useQrInstead', 'Use QR code instead')}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={p.onClose}>
          {isUpdate ? t('common.cancel', 'Cancel') : t('bots.discord.setup.close', 'Close')}
        </Button>
        <Button type="submit" disabled={p.busy || !id || !secret.trim()}>
          {p.busy && <Loader2 className="size-3.5 animate-spin" />}
          {isUpdate
            ? t('bots.dingtalk.manual.saveAndReconnect', 'Save & reconnect')
            : t('bots.dingtalk.manual.connect', 'Connect')}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function DingTalkPairStep(
  p: DingTalkStepCommon & { step: Extract<DingTalkSetupStep, { kind: 'pair' }> }
): React.JSX.Element {
  const t = useTranslate()
  const code = p.step.pairingCode ?? p.step.app.pairingCode
  return (
    <div className="space-y-4">
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        {t(
          'bots.dingtalk.pair.lead',
          'Find the robot in DingTalk and send it this message in a direct chat, so Orca knows you own it. Only you and people you invite can ask {{name}}.',
          { name: p.botName }
        )}
      </p>
      {code ? (
        <CopyFieldRow
          text={formatDingTalkPairingCommand(code)}
          label={t('bots.dingtalk.pair.copy', 'Copy pairing message')}
        />
      ) : (
        <p className="text-xs text-muted-foreground">
          {t('bots.dingtalk.pair.noCode', 'Too many codes this hour. Try again later.')}
        </p>
      )}
      <div className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status">
        <AttentionDot />
        {t('bots.dingtalk.pair.waiting', 'Waiting for your message in DingTalk…')}
      </div>
      <DingTalkErrorAlert error={p.step.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
      </DialogFooter>
    </div>
  )
}

/** How to reach the robot: by its DingTalk name when Orca knows it, else without a name. */
export function useDingTalkHowToAsk(robotName: string | undefined): string {
  const t = useTranslate()
  return robotName
    ? t(
        'bots.dingtalk.connection.howToAsk',
        'Send a direct message to <code>{{name}}</code> in DingTalk, or mention <code>@{{name}}</code> in a group.',
        { name: robotName, ...HOW_TO_ASK_ESCAPED }
      )
    : t(
        'bots.dingtalk.connection.howToAskUnnamed',
        'Send the robot a direct message in DingTalk, or mention it with @ in a group where it was added.'
      )
}

export function DingTalkConnectedStep(
  p: DingTalkStepCommon & {
    step: Extract<DingTalkSetupStep, { kind: 'connected' }>
    isLocal: boolean
  }
): React.JSX.Element {
  const t = useTranslate()
  const howToAsk = useDingTalkHowToAsk(p.step.app.robotName)
  return (
    <div className="space-y-4">
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        <BotHowToAsk text={howToAsk} />
      </p>
      <p className="text-xs text-muted-foreground">
        {p.isLocal
          ? t('bots.dingtalk.connection.listens', 'Listens while {{host}} is awake.', {
              host: p.hostLabel
            })
          : t('bots.dingtalk.connection.listensServer', 'Listens while {{host}} is running.', {
              host: p.hostLabel
            })}
      </p>
      <DialogFooter>
        <Button autoFocus onClick={p.onClose}>
          {t('bots.dingtalk.setup.done', 'Done')}
        </Button>
      </DialogFooter>
    </div>
  )
}
