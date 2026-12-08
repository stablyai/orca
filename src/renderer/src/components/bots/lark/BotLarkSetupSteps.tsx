// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { LarkRegion } from '../../../../../shared/connector-bot-lark-contract'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { ConnectWaiting, StepCard } from '../connector-connect-parts'
import { ConnectorTryIt } from '../ConnectorTryIt'
import { BotLarkQrFrame } from './BotLarkQrFrame'
import {
  formatLarkCountdown,
  larkOpenAppUrl,
  larkRegionApiHost,
  type LarkSetupStep
} from './lark-setup-step'

export function CopyFieldRow({ text, label }: { text: string; label: string }): React.JSX.Element {
  return (
    <div className="flex items-center gap-2">
      <span
        title={text}
        className="flex h-8 min-w-0 flex-1 items-center truncate rounded-md border border-border bg-muted/60 px-2.5 font-mono text-[11.5px] text-muted-foreground"
      >
        {text}
      </span>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-card">
        <CopyTextButton text={text} label={label} />
      </span>
    </div>
  )
}

export function RegionPicker(p: {
  region: LarkRegion
  onPick: (r: LarkRegion) => void
}): React.JSX.Element {
  const t = useTranslate()
  const opts: { id: LarkRegion; label: string }[] = [
    { id: 'feishu', label: t('bots.lark.region.feishu', 'Feishu (中国大陆)') },
    { id: 'lark', label: t('bots.lark.region.lark', 'Lark') }
  ]
  return (
    <div
      className="grid grid-cols-2 gap-2"
      role="radiogroup"
      aria-label={t('bots.lark.setup.step1Title', 'Choose Feishu or Lark')}
    >
      {opts.map((opt) => {
        const checked = p.region === opt.id
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={checked}
            onClick={() => p.onPick(opt.id)}
            className={cn(
              'flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-[13px] transition-colors',
              checked
                ? 'border-primary bg-accent/40'
                : 'border-border bg-background hover:bg-muted/40'
            )}
          >
            <span
              aria-hidden
              className={cn(
                'size-3.5 shrink-0 rounded-full border',
                checked ? 'border-[4px] border-primary' : 'border-muted-foreground/60'
              )}
            />
            <span className="min-w-0">
              <span className="block truncate font-medium leading-tight">{opt.label}</span>
              <span className="block truncate font-mono text-[11px] text-muted-foreground">
                {larkRegionApiHost(opt.id)}
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

export function LarkRegionAndQrSteps(p: {
  botName: string
  hostLabel: string
  step: Extract<LarkSetupStep, { kind: 'region' | 'qr' }>
  busy: boolean
  remainingMs: number
  onPickRegion: (region: LarkRegion) => void
  onShowQr: () => void
  onRefreshQr: () => void
  onManual: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const isFeishu = p.step.region === 'feishu'
  const service = isFeishu
    ? t('bots.lark.service.feishu', 'Feishu')
    : t('bots.lark.service.lark', 'Lark')
  const otherService = isFeishu
    ? t('bots.lark.service.lark', 'Lark')
    : t('bots.lark.service.feishu', 'Feishu')
  const pickerLabel = isFeishu
    ? t('bots.lark.region.feishu', 'Feishu (中国大陆)')
    : t('bots.lark.region.lark', 'Lark')
  const qr = p.step.kind === 'qr'

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2.5">
        <StepCard
          n={1}
          title={t('bots.lark.setup.step1Title', 'Choose Feishu or Lark')}
          state={qr ? 'done' : 'active'}
          meta={qr ? pickerLabel : undefined}
        >
          {!qr ? (
            <div className="space-y-2.5 pl-7">
              <RegionPicker region={p.step.region} onPick={p.onPickRegion} />
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t(
                  'bots.lark.setup.step1Note',
                  'Creates a dedicated {{service}} app for {{name}} with permission to read group messages so it can follow replies in its threads. Your org admin may need to approve this permission.',
                  { service, name: p.botName }
                )}
              </p>
            </div>
          ) : null}
        </StepCard>
        <StepCard
          n={2}
          title={t('bots.lark.setup.step2Title', 'Scan QR code in {{service}}', { service })}
          state={qr ? 'active' : 'upcoming'}
        >
          {p.step.kind !== 'qr' ? (
            <p className="pl-7 text-xs leading-relaxed text-muted-foreground">
              {t(
                'bots.lark.setup.step2Preview',
                'Scan with the {{service}} app to create {{name}}’s bot and connect it to {{host}}.',
                {
                  service,
                  name: p.botName,
                  host: p.hostLabel
                }
              )}
            </p>
          ) : (
            <div className="space-y-3 pl-7">
              <div className="flex items-start gap-3.5">
                <BotLarkQrFrame
                  value={p.step.session.verificationUriComplete}
                  label={t('bots.lark.setup.step2Title', 'Scan QR code in {{service}}', {
                    service
                  })}
                />
                <div className="min-w-0 flex-1 space-y-2">
                  {p.step.expired ? (
                    <Button size="sm" variant="outline" disabled={p.busy} onClick={p.onRefreshQr}>
                      {t('bots.lark.setup.refreshQr', 'Refresh QR code')}
                    </Button>
                  ) : (
                    <ConnectWaiting
                      label={t('bots.lark.setup.waitingScan', 'Waiting for scan in {{service}}…', {
                        service
                      })}
                      action={<span />}
                    />
                  )}
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t(
                      'bots.lark.setup.qrExpiry',
                      'Expires in {{time}}. Switches automatically if you scan with {{otherService}}.',
                      {
                        time: formatLarkCountdown(p.remainingMs),
                        otherService
                      }
                    )}
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    <BotHowToAsk
                      text={t(
                        'bots.lark.setup.qrGroupNote',
                        'Requests group-message access so {{name}} can follow thread replies without <code>@{{name}}</code>. Your org admin may need to approve it.',
                        { name: p.botName, ...HOW_TO_ASK_ESCAPED }
                      )}
                    />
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
      {p.step.error ? (
        <p role="alert" className="text-sm text-destructive">
          {p.step.error}
        </p>
      ) : null}
      <DialogFooter className="items-center">
        <Button variant="link-muted" size="inlineText" className="mr-auto" onClick={p.onManual}>
          {qr
            ? t('bots.lark.setup.manualShort', 'Set up manually')
            : t('bots.lark.setup.manualLink', 'Set up manually with App ID & Secret')}
        </Button>
        <Button variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        {p.step.kind === 'qr' ? (
          (() => {
            const url = p.step.session.verificationUriComplete
            return (
              <Button variant="outline" onClick={() => void window.api.shell.openUrl(url)}>
                {t('bots.lark.setup.openInBrowser', 'Open in browser')}
                <ExternalLink className="size-3.5" />
              </Button>
            )
          })()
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

export function LarkConnectedStep(p: {
  botName: string
  region: LarkRegion
  isLocal: boolean
  hostLabel: string
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const service =
    p.region === 'feishu'
      ? t('bots.lark.service.feishu', 'Feishu')
      : t('bots.lark.service.lark', 'Lark')
  return (
    <div className="space-y-4">
      <ConnectorTryIt
        heading={t('bots.lark.setup.tryIt', 'Try it in {{service}}', { service })}
        ways={[
          {
            key: 'dm',
            lead: t('bots.lark.setup.tryItDm', 'Direct message {{name}}', { name: p.botName }),
            shown: "Summarize today's deploy",
            copy: "Summarize today's deploy"
          },
          {
            key: 'group',
            lead: t('bots.lark.setup.tryItGroup', 'or mention in any group {{name}} is in', {
              name: p.botName
            }),
            shown: `@${p.botName} check staging logs`,
            copy: `@${p.botName} check staging logs`
          }
        ]}
        note={t(
          'bots.lark.setup.doneNote',
          'Only you can ask {{name}} right now. Add people anytime in Connectors.',
          { name: p.botName }
        )}
      />
      <p className="text-xs leading-relaxed text-muted-foreground">
        {p.isLocal
          ? t(
              'bots.lark.setup.hostAwakeLocal',
              '{{name}} listens while {{host}} is awake. Credentials stay encrypted on this computer.',
              { name: p.botName, host: p.hostLabel }
            )
          : t(
              'bots.lark.setup.hostAwakeServer',
              '{{name}} listens while {{host}} is running. Credentials stay encrypted on {{host}}.',
              { name: p.botName, host: p.hostLabel }
            )}
      </p>
      <DialogFooter>
        <Button
          variant="outline"
          onClick={() => void window.api.shell.openUrl(larkOpenAppUrl(p.region))}
        >
          {t('bots.lark.setup.openService', 'Open in {{service}}', { service })}
          <ExternalLink className="size-3.5" />
        </Button>
        <Button onClick={p.onDone}>{t('bots.discord.setup.done', 'Done')}</Button>
      </DialogFooter>
    </div>
  )
}
