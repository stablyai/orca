// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { RadioGroup, RadioGroupItemSlot } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import type { LarkRegion } from '#shared/connector-bot-lark-contract'
import { AttentionDot } from '../needs-you/AttentionDot'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { formatQrCountdown } from '../connectors/connector-qr-countdown'
import { ConnectorQrStep } from '../connectors/ConnectorQrStep'
import {
  LARK_SETUP_ERR,
  larkAdminApprovalUrl,
  larkAppDisplayName,
  larkEndpointSettingReason,
  type LarkSetupError,
  type LarkSetupStep
} from './lark-setup-step'

export type LarkStepCommon = {
  botName: string
  hostLabel: string
  service: string
  busy: boolean
  onClose: () => void
}

export function LarkErrorAlert(p: {
  id?: string
  error: LarkSetupError | null
  service: string
  hostLabel: string
  manual?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!p.error) {
    return null
  }
  const duplicateWhere =
    p.error === LARK_SETUP_ERR.appAlreadyLinked
      ? 'local'
      : typeof p.error === 'object' && p.error.code === LARK_SETUP_ERR.appAlreadyLinked
        ? p.error.where
        : null
  const settingReason = larkEndpointSettingReason(p.error)
  const endpointMessage =
    p.error === LARK_SETUP_ERR.invalidEndpointSetting
      ? t(
          'bots.lark.error.invalidApiBaseUrl',
          'Check the HTTPS API base URL. To change servers, remove the app first.'
        )
      : null
  const message = settingReason
    ? t(
        'bots.lark.error.invalidEndpointSetting',
        '{{reason}} Correct or remove this environment variable on {{host}}, then restart Orca.',
        { reason: settingReason, host: p.hostLabel }
      )
    : duplicateWhere === 'local'
      ? t(
          'bots.lark.error.appAlreadyLinkedLocal',
          'This {{service}} app is already connected on this computer. Disconnect it first, or use a separate app.',
          { service: p.service }
        )
      : duplicateWhere === 'unknown'
        ? t(
            'bots.lark.error.appAlreadyLinked',
            'This {{service}} app is already connected on another computer. Disconnect it there, or use a separate app.',
            { service: p.service }
          )
        : duplicateWhere !== null
          ? t(
              'bots.lark.error.appAlreadyLinkedHost',
              'This {{service}} app is already connected on {{host}}. Disconnect it there, or use a separate app.',
              { service: p.service, host: duplicateWhere.host }
            )
          : p.error === LARK_SETUP_ERR.invalidCredentials
            ? t(
                'bots.lark.error.invalidCredentials',
                'Those credentials were not accepted by {{service}}. Check the App ID, App Secret, and region.',
                p
              )
            : p.error === LARK_SETUP_ERR.denied
              ? t(
                  'bots.lark.error.denied',
                  'Sign-in was cancelled in {{service}}. Scan again or set up manually.',
                  p
                )
              : typeof p.error === 'object' && p.error.code === LARK_SETUP_ERR.apiRefused
                ? t(
                    'bots.lark.error.apiRefused',
                    '{{service}} refused the connection: {{reason}}',
                    { service: p.service, reason: p.error.detail }
                  )
                : p.error === LARK_SETUP_ERR.platformPolicy
                  ? t(
                      'bots.lark.error.platformPolicy',
                      '{{service}} blocked this app (platform policy).',
                      p
                    )
                  : p.error === LARK_SETUP_ERR.botFeatureDisabled
                    ? t(
                        'bots.lark.error.botFeatureDisabled',
                        'Turn on the bot feature for this app in the {{service}} developer console.',
                        p
                      )
                    : p.error === LARK_SETUP_ERR.network
                      ? t(
                          'bots.lark.error.network',
                          "Couldn't reach {{service}} (network or proxy).",
                          p
                        )
                      : p.manual
                        ? t(
                            'bots.lark.error.manualGeneric',
                            'Could not connect to {{service}}. Try again.',
                            p
                          )
                        : t(
                            'bots.lark.error.generic',
                            'Could not connect to {{service}}. Try again or set up manually.',
                            p
                          )
  return (
    <p id={p.id} role="alert" className="text-sm text-destructive">
      {endpointMessage ?? message}
    </p>
  )
}

export function CopyFieldRow(p: { text: string; label: string }): React.JSX.Element {
  return (
    <div className="flex items-center gap-2">
      <span
        title={p.text}
        className="flex h-8 min-w-0 flex-1 items-center truncate rounded-md border border-border bg-muted/60 px-2.5 font-mono text-[11.5px] text-muted-foreground"
      >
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
  return (
    <RadioGroup
      value={p.region}
      onValueChange={(value) => {
        if (value === 'feishu' || value === 'lark') {
          p.onPick(value)
        }
      }}
      aria-label={t('bots.lark.setup.step1Title', 'Choose Feishu or Lark')}
    >
      {(['feishu', 'lark'] as const).map((id) => {
        const on = p.region === id
        return (
          <RadioGroupItemSlot key={id} value={id}>
            <button
              type="button"
              className={cn(
                'flex min-h-10 w-full items-center gap-2.5 rounded-lg border px-3 py-[9px] text-left text-[13px] transition-colors',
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
              <span className="min-w-0 truncate font-medium leading-tight">
                {id === 'feishu'
                  ? t('bots.lark.region.feishu', 'Feishu (中国大陆)')
                  : t('bots.lark.region.lark', 'Lark')}
              </span>
            </button>
          </RadioGroupItemSlot>
        )
      })}
    </RadioGroup>
  )
}

export function LarkRegionAndQrSteps(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'region' | 'qr' }>
    remainingMs: number
    canScan: boolean
    onPickRegion: (region: LarkRegion) => void
    onShowQr: () => void
    onManual: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const canQr = p.canScan
  const manualLabel = t('bots.lark.setup.manualShort', 'Set up manually')
  const showQrLabel = t('bots.lark.setup.showQr', 'Show QR code')
  if (p.step.kind === 'qr') {
    const qrUrl = p.step.session?.verificationUriComplete ?? null
    // "Expired" only once it is: a link with time left still works.
    const expired = p.step.expired || (p.step.session !== null && p.remainingMs <= 0)
    const dead = expired || p.step.error !== null
    const countdown = dead || !p.step.session ? null : formatQrCountdown(p.remainingMs)
    const retry = canQr && (
      <Button type="button" variant="link" size="inlineText" disabled={p.busy} onClick={p.onShowQr}>
        {t('bots.lark.setup.getNewCode', 'Get a new code')}
      </Button>
    )
    const waiting = countdown
      ? t('bots.lark.setup.waitingCountdown', 'Waiting for scan · expires in {{time}}', {
          time: countdown
        })
      : t('bots.lark.setup.waitingShort', 'Waiting for scan…')
    const status = p.step.error ? (
      <p role="alert" className="text-xs text-destructive">
        {p.step.error === LARK_SETUP_ERR.denied
          ? t('bots.lark.error.qrDenied', 'Sign-in was cancelled in {{service}}.', p)
          : t('bots.lark.error.qrGeneric', 'Could not connect to {{service}}.', p)}{' '}
        {retry}
      </p>
    ) : expired ? (
      <p role="status" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <span>{t('bots.lark.setup.linkExpired', 'Link expired.')}</span>
        {retry}
      </p>
    ) : (
      <p role="status" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        <span>{waiting}</span>
      </p>
    )
    return (
      <ConnectorQrStep
        qrValue={qrUrl}
        qrLabel={t('bots.lark.setup.step2Title', 'Scan QR code in {{service}}', p)}
        inactive={dead}
        lead={t(
          'bots.lark.setup.scanLead',
          'Scan with the {{service}} app, or open it in your browser.',
          p
        )}
        status={status}
        alternative={{ label: manualLabel, onClick: p.onManual }}
        activeLink={dead ? '' : (qrUrl ?? '')}
        openLabel={t('bots.lark.setup.openInBrowser', 'Open in browser')}
        onOpenLink={openAppHttpLink}
        copyLabel={t('bots.lark.setup.copyLink', 'Copy link')}
        closeLabel={t('bots.discord.setup.close', 'Close')}
        onClose={p.onClose}
      />
    )
  }
  return (
    <div className="space-y-[18px]">
      <div>
        <p className="mb-2 text-xs font-medium text-muted-foreground">
          {t('bots.lark.setup.step1Title', 'Choose Feishu or Lark')}
        </p>
        <RegionPicker region={p.step.region} onPick={p.onPickRegion} />
      </div>
      <LarkErrorAlert error={p.step.error} service={p.service} hostLabel={p.hostLabel} />
      <DialogFooter className="items-center">
        {canQr && (
          <Button variant="link-muted" size="inlineText" className="mr-auto" onClick={p.onManual}>
            {manualLabel}
          </Button>
        )}
        <Button variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        <Button disabled={canQr && p.busy} onClick={canQr ? p.onShowQr : p.onManual}>
          <span className="inline-grid items-center justify-items-center">
            <span
              className={cn(
                'col-start-1 row-start-1 inline-flex items-center gap-2',
                !canQr && 'invisible'
              )}
              aria-hidden={!canQr || undefined}
            >
              {canQr && p.busy && <Loader2 className="size-3.5 animate-spin" />}
              {showQrLabel}
            </span>
            <span
              className={cn('col-start-1 row-start-1', canQr && 'invisible')}
              aria-hidden={canQr || undefined}
            >
              {manualLabel}
            </span>
          </span>
        </Button>
      </DialogFooter>
    </div>
  )
}

export function LarkPendingAdminStep(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'pending-admin' }>
    onCheckAgain: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const appName = larkAppDisplayName(p.step.app.botName, p.botName)
  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed">
        <BotHowToAsk
          text={t(
            'bots.lark.setup.pendingMentionOnly',
            'Direct messages and <code>@{{name}}</code> mentions work now (mention again for each group follow-up).',
            { name: appName, ...HOW_TO_ASK_ESCAPED }
          )}
        />
      </p>
      <div className="space-y-2">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.lark.setup.pendingOptionalAdmin',
            'Optional: an org admin can approve thread following here.'
          )}
        </p>
        <CopyFieldRow
          text={larkAdminApprovalUrl(p.step.region, p.step.app.appId)}
          label={t('bots.lark.setup.copyAdminLink', 'Copy admin approval link')}
        />
      </div>
      <LarkErrorAlert error={p.step.error} service={p.service} hostLabel={p.hostLabel} />
      <DialogFooter>
        <Button variant="ghost" disabled={p.busy} onClick={p.onCheckAgain}>
          {p.busy && <Loader2 className="size-3.5 animate-spin" />}
          {t('bots.lark.setup.checkAgain', 'Check again')}
        </Button>
        <Button autoFocus onClick={p.onClose}>
          {t('bots.discord.setup.done', 'Done')}
        </Button>
      </DialogFooter>
    </div>
  )
}

export function LarkPendingEnableStep(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'pending-enable' }>
    onCheckAgain: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const org = p.step.app.tenantName || t('bots.lark.setup.yourOrg', 'Your organization')
  const appName = larkAppDisplayName(p.step.app.botName, p.botName)
  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed">
        {t(
          'bots.lark.setup.pendingEnableBody',
          '{{org}} requires a {{service}} admin to enable {{name}} before anyone can message it.',
          { org, service: p.service, name: appName }
        )}
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        <BotHowToAsk
          text={t(
            'bots.lark.setup.pendingDetail',
            'Direct messages and <code>@{{name}}</code> mentions work once the app is enabled. Follow-ups without <code>@{{name}}</code> start automatically once an admin approves.',
            { name: appName, ...HOW_TO_ASK_ESCAPED }
          )}
        />
      </p>
      <div className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status">
        <AttentionDot />
        {t('bots.lark.setup.pendingStatus', 'Waiting for approval in {{org}}…', { org })}
      </div>
      <CopyFieldRow
        text={larkAdminApprovalUrl(p.step.region, p.step.app.appId)}
        label={t('bots.lark.setup.copyAdminLink', 'Copy admin approval link')}
      />
      <LarkErrorAlert error={p.step.error} service={p.service} hostLabel={p.hostLabel} />
      <DialogFooter>
        <Button variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        <Button autoFocus disabled={p.busy} onClick={p.onCheckAgain}>
          {p.busy && <Loader2 className="size-3.5 animate-spin" />}
          {t('bots.lark.setup.checkAgain', 'Check again')}
        </Button>
      </DialogFooter>
    </div>
  )
}
