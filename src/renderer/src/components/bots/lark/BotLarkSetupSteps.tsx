// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import type { LarkRegion } from '../../../../../shared/connector-bot-lark-contract'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { ConnectWaiting, StepCard } from '../connector-connect-parts'
import { ConnectorTryIt } from '../ConnectorTryIt'
import { BotLarkQrFrame } from './BotLarkQrFrame'
import {
  formatLarkCountdown,
  LARK_SETUP_ERR,
  larkOpenAppUrl,
  larkRegionApiHost,
  type LarkSetupStep
} from './lark-setup-step'

export type LarkStepCommon = {
  botName: string
  hostLabel: string
  busy: boolean
  onClose: () => void
}

type Translate = ReturnType<typeof useTranslate>

export const larkService = (t: Translate, r: LarkRegion): string =>
  r === 'feishu' ? t('bots.lark.service.feishu', 'Feishu') : t('bots.lark.service.lark', 'Lark')

const regionLabel = (t: Translate, r: LarkRegion): string =>
  r === 'feishu'
    ? t('bots.lark.region.feishu', 'Feishu (中国大陆)')
    : t('bots.lark.region.lark', 'Lark')

export function LarkErrorAlert(p: {
  error: string | null
  service: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!p.error) {
    return null
  }
  const s = { service: p.service }
  let msg = t(
    'bots.lark.error.generic',
    'Could not connect to {{service}}. Try again or set up manually.',
    s
  )
  if (p.error === LARK_SETUP_ERR.invalidCredentials) {
    msg = t(
      'bots.lark.error.invalidCredentials',
      'Those credentials were not accepted by {{service}}. Check the App ID, App Secret, and region.',
      s
    )
  } else if (p.error === LARK_SETUP_ERR.denied) {
    msg = t(
      'bots.lark.error.denied',
      'Sign-in was cancelled in {{service}}. Scan again or set up manually.',
      s
    )
  } else if (p.error === LARK_SETUP_ERR.disconnect) {
    msg = t('bots.lark.error.disconnectFailed', 'Could not disconnect {{service}}. Try again.', s)
  } else if (p.error === LARK_SETUP_ERR.poll) {
    msg = t(
      'bots.lark.error.pollFailed',
      'Could not reach {{service}} to check scan status. Refresh the QR code or set up manually.',
      s
    )
  }
  return (
    <p role="alert" className="text-sm text-destructive">
      {msg}
    </p>
  )
}

const FIELD_CLS =
  'flex h-8 min-w-0 flex-1 items-center truncate rounded-md border border-border bg-muted/60 px-2.5 font-mono text-[11.5px] text-muted-foreground'

export function CopyFieldRow(p: { text: string; label: string }): React.JSX.Element {
  return (
    <div className="flex items-center gap-2">
      <span title={p.text} className={FIELD_CLS}>
        {p.text}
      </span>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-card">
        <CopyTextButton text={p.text} label={p.label} />
      </span>
    </div>
  )
}

export function RegionPicker(p: {
  region: LarkRegion
  onPick: (r: LarkRegion) => void
}): React.JSX.Element {
  const t = useTranslate()
  const aria = t('bots.lark.setup.step1Title', 'Choose Feishu or Lark')
  return (
    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={aria}>
      {(['feishu', 'lark'] as const).map((id) => {
        const on = p.region === id
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => p.onPick(id)}
            className={cn(
              'flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-[13px] transition-colors',
              on ? 'border-primary bg-accent/40' : 'border-border bg-background hover:bg-muted/40'
            )}
          >
            <span
              aria-hidden
              className={cn(
                'size-3.5 shrink-0 rounded-full border',
                on ? 'border-[4px] border-primary' : 'border-muted-foreground/60'
              )}
            />
            <span className="min-w-0">
              <span className="block truncate font-medium leading-tight">{regionLabel(t, id)}</span>
              <span className="block truncate font-mono text-[11px] text-muted-foreground">
                {larkRegionApiHost(id)}
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

export function LarkRegionAndQrSteps(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'region' | 'qr' }>
    remainingMs: number
    onPickRegion: (region: LarkRegion) => void
    onShowQr: () => void
    onManual: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const service = larkService(t, p.step.region)
  const otherService = larkService(t, p.step.region === 'feishu' ? 'lark' : 'feishu')
  const step2Title = t('bots.lark.setup.step2Title', 'Scan QR code in {{service}}', { service })
  const qr = p.step.kind === 'qr'
  const qrUrl = p.step.kind === 'qr' ? p.step.session.verificationUriComplete : null
  const vars = { service, name: p.botName, host: p.hostLabel }
  const step1Note = t(
    'bots.lark.setup.step1Note',
    'Creates a dedicated {{service}} app for {{name}} with permission to read group messages so it can follow replies in its threads. Your org admin may need to approve this permission.',
    vars
  )
  const step2Preview = t(
    'bots.lark.setup.step2Preview',
    'Scan with the {{service}} app to create {{name}}’s bot and connect it to {{host}}.',
    vars
  )
  const groupNote = t(
    'bots.lark.setup.qrGroupNote',
    'Requests group-message access so {{name}} can follow thread replies without <code>@{{name}}</code>. Your org admin may need to approve it.',
    { name: p.botName, ...HOW_TO_ASK_ESCAPED }
  )
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2.5">
        <StepCard
          n={1}
          title={t('bots.lark.setup.step1Title', 'Choose Feishu or Lark')}
          state={qr ? 'done' : 'active'}
          meta={qr ? regionLabel(t, p.step.region) : undefined}
        >
          {!qr ? (
            <div className="space-y-2.5 pl-7">
              <RegionPicker region={p.step.region} onPick={p.onPickRegion} />
              <p className="text-xs leading-relaxed text-muted-foreground">{step1Note}</p>
            </div>
          ) : null}
        </StepCard>
        <StepCard n={2} title={step2Title} state={qr ? 'active' : 'upcoming'}>
          {p.step.kind !== 'qr' ? (
            <p className="pl-7 text-xs leading-relaxed text-muted-foreground">{step2Preview}</p>
          ) : (
            <div className="space-y-3 pl-7">
              <div className="flex items-start gap-3.5">
                <BotLarkQrFrame value={p.step.session.verificationUriComplete} label={step2Title} />
                <div className="min-w-0 flex-1 space-y-2">
                  {p.step.expired || p.step.error ? (
                    <Button size="sm" variant="outline" disabled={p.busy} onClick={p.onShowQr}>
                      {t('bots.lark.setup.refreshQr', 'Refresh QR code')}
                    </Button>
                  ) : (
                    <ConnectWaiting
                      label={t('bots.lark.setup.waitingScan', 'Waiting for scan in {{service}}…', {
                        service
                      })}
                      action={null}
                    />
                  )}
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {p.step.expired
                      ? t('bots.lark.setup.qrExpired', 'QR code expired.')
                      : t(
                          'bots.lark.setup.qrExpiry',
                          'Expires in {{time}}. Switches automatically if you scan with {{otherService}}.',
                          { time: formatLarkCountdown(p.remainingMs), otherService }
                        )}
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    <BotHowToAsk text={groupNote} />
                  </p>
                </div>
              </div>
              <CopyFieldRow
                text={p.step.session.verificationUriComplete}
                label={t('bots.lark.setup.copyQrLink', 'Copy registration link')}
              />
            </div>
          )}
        </StepCard>
      </div>
      <LarkErrorAlert error={p.step.error} service={service} />
      <DialogFooter className="items-center">
        <Button variant="link-muted" size="inlineText" className="mr-auto" onClick={p.onManual}>
          {qr
            ? t('bots.lark.setup.manualShort', 'Set up manually')
            : t('bots.lark.setup.manualLink', 'Set up manually with App ID & Secret')}
        </Button>
        <Button variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        {qrUrl ? (
          <Button variant="outline" onClick={() => openAppHttpLink(qrUrl)}>
            {t('bots.lark.setup.openInBrowser', 'Open in browser')}
            <ExternalLink className="size-3.5" />
          </Button>
        ) : (
          <Button disabled={p.busy} onClick={p.onShowQr}>
            {p.busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('bots.lark.setup.showQr', 'Show QR code')}
          </Button>
        )}
      </DialogFooter>
    </div>
  )
}

export function LarkConnectedStep(
  p: LarkStepCommon & { region: LarkRegion; error: string | null; isLocal: boolean }
): React.JSX.Element {
  const t = useTranslate()
  const service = larkService(t, p.region)
  const dm = t('bots.lark.setup.tryItDmExample', "Summarize today's deploy")
  const grp = t('bots.lark.setup.tryItGroupExample', '@{{name}} check staging logs', {
    name: p.botName
  })
  const v = { name: p.botName, host: p.hostLabel }
  const dmLead = t('bots.lark.setup.tryItDm', 'Direct message {{name}}', v)
  const grpLead = t('bots.lark.setup.tryItGroup', 'or mention in any group {{name}} is in', v)
  const note = t(
    'bots.lark.setup.doneNote',
    'Only you can ask {{name}} right now. Add people anytime in Connectors.',
    v
  )
  const awake = p.isLocal
    ? t(
        'bots.lark.setup.hostAwakeLocal',
        '{{name}} listens while {{host}} is awake. Credentials stay encrypted on this computer.',
        v
      )
    : t(
        'bots.lark.setup.hostAwakeServer',
        '{{name}} listens while {{host}} is running. Credentials stay encrypted on {{host}}.',
        v
      )
  return (
    <div className="space-y-4">
      <ConnectorTryIt
        heading={t('bots.lark.setup.tryIt', 'Try it in {{service}}', { service })}
        ways={[
          { key: 'dm', lead: dmLead, shown: dm, copy: dm },
          { key: 'group', lead: grpLead, shown: grp, copy: grp }
        ]}
        note={note}
      />
      <p className="text-xs leading-relaxed text-muted-foreground">{awake}</p>
      <LarkErrorAlert error={p.error} service={service} />
      <DialogFooter>
        <Button variant="outline" onClick={() => openAppHttpLink(larkOpenAppUrl(p.region))}>
          {t('bots.lark.setup.openService', 'Open in {{service}}', { service })}
          <ExternalLink className="size-3.5" />
        </Button>
        <Button onClick={p.onClose}>{t('bots.discord.setup.done', 'Done')}</Button>
      </DialogFooter>
    </div>
  )
}
