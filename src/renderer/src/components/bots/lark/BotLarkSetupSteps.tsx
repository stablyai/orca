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
import {
  LARK_GROUP_MODES,
  larkGroupMode,
  type LarkGroupMode,
  type LarkRegion
} from '../../../../../shared/connector-bot-lark-contract'
import { AttentionDot } from '../AttentionDot'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { formatQrCountdown } from '../connector-qr-countdown'
import { ConnectorQrStep } from '../ConnectorQrStep'
import {
  LARK_SETUP_ERR,
  larkAdminApprovalUrl,
  larkAppDisplayName,
  larkAppSettingsUrl,
  larkRegionSupportsQr,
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
  error: string | null
  service: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!p.error) {
    return null
  }
  return (
    <p role="alert" className="text-sm text-destructive">
      {p.error === LARK_SETUP_ERR.invalidCredentials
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
          : t(
              'bots.lark.error.generic',
              'Could not connect to {{service}}. Try again or set up manually.',
              p
            )}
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

export function GroupModePicker(p: {
  groupMode: LarkGroupMode
  onPick: (m: LarkGroupMode) => void
}): React.JSX.Element {
  const t = useTranslate()
  const copy: Record<LarkGroupMode, { label: string; detail: string }> = {
    mention_only: {
      label: t('bots.lark.setup.groupMentionOnly', 'Only when mentioned'),
      detail: t(
        'bots.lark.setup.groupMentionOnlyDetail',
        'No group-read permission and no admin approval. Without it the platform only sends @mentions, so a thread follow-up needs another @mention.'
      )
    },
    all_group_messages: {
      label: t('bots.lark.setup.groupAll', 'Every group message'),
      detail: t(
        'bots.lark.setup.groupAllDetail',
        'Adds group-read access so thread follow-ups work without another @mention. An admin may have to approve it.'
      )
    }
  }
  return (
    <RadioGroup
      value={p.groupMode}
      onValueChange={(value) => {
        if (value === 'mention_only' || value === 'all_group_messages') {
          p.onPick(value)
        }
      }}
      aria-label={t('bots.lark.setup.groupHeading', 'Group messages')}
    >
      {LARK_GROUP_MODES.map((mode) => {
        const on = p.groupMode === mode
        return (
          <RadioGroupItemSlot key={mode} value={mode}>
            <button
              type="button"
              className={cn(
                'flex w-full items-start gap-2.5 rounded-lg border px-3 py-[9px] text-left text-[13px] transition-colors',
                on ? 'border-primary bg-accent/40' : 'border-border bg-background hover:bg-muted/40'
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'mt-1 size-3.5 shrink-0 rounded-full border',
                  on ? 'border-[4px] border-primary' : 'border-muted-foreground/60'
                )}
              />
              <span className="min-w-0">
                <span className="block font-medium leading-tight">{copy[mode].label}</span>
                <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                  {copy[mode].detail}
                </span>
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
    onPickRegion: (region: LarkRegion) => void
    onPickGroupMode: (mode: LarkGroupMode) => void
    onShowQr: () => void
    onManual: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const canQr = larkRegionSupportsQr(p.step.region)
  const manualLabel = t('bots.lark.setup.manualShort', 'Set up manually')
  const showQrLabel = t('bots.lark.setup.showQr', 'Show QR code')
  if (p.step.kind === 'qr') {
    const qrUrl = p.step.session.verificationUriComplete
    // "Expired" only once it is: a link with time left still works.
    const expired = p.step.expired || p.remainingMs <= 0
    const dead = expired || p.step.error !== null
    const countdown = dead ? null : formatQrCountdown(p.remainingMs)
    const retry = (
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
        activeLink={dead ? '' : qrUrl}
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
      <div>
        <p className="mb-2 text-xs font-medium text-muted-foreground">
          {t('bots.lark.setup.groupHeading', 'Group messages')}
        </p>
        <GroupModePicker groupMode={p.step.groupMode} onPick={p.onPickGroupMode} />
      </div>
      <LarkErrorAlert error={p.step.error} service={p.service} />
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
  const org = p.step.app.tenantName || t('bots.lark.setup.yourOrg', 'Your organization')
  const appName = larkAppDisplayName(p.step.app.botName, p.botName)
  const activation = Boolean(p.step.app.activationPending)
  // Mention-only never asks for group read, so no admin approval is pending for it in any state.
  const mentionOnly = larkGroupMode(p.step.app.groupMode) === 'mention_only'
  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed">
        {activation
          ? t(
              'bots.lark.setup.pendingActivationBody',
              '{{org}} has not released {{name}}’s {{service}} app version yet, so {{service}} does not push messages to it.',
              { org, service: p.service, name: p.botName }
            )
          : t(
              'bots.lark.setup.pendingBody',
              '{{org}} requires a {{service}} admin to approve {{name}}’s group-message permission before it can read unmentioned thread replies.',
              { org, service: p.service, name: p.botName }
            )}
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        <BotHowToAsk
          text={
            activation
              ? mentionOnly
                ? t(
                    'bots.lark.setup.pendingActivationDetailMentionOnly',
                    'Direct messages and <code>@{{name}}</code> mentions work once the version is published; a group thread it is already part of continues on the next <code>@{{name}}</code>. This screen updates by itself.',
                    { name: appName, ...HOW_TO_ASK_ESCAPED }
                  )
                : t(
                    'bots.lark.setup.pendingActivationDetail',
                    'Direct messages and <code>@{{name}}</code> mentions work once the version is published; this screen updates by itself.',
                    { name: appName, ...HOW_TO_ASK_ESCAPED }
                  )
              : t(
                  'bots.lark.setup.pendingDetail',
                  'Direct messages and <code>@{{name}}</code> mentions work once the app is enabled. Follow-ups without <code>@{{name}}</code> start automatically once an admin approves.',
                  { name: appName, ...HOW_TO_ASK_ESCAPED }
                )
          }
        />
      </p>
      <div className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status">
        <AttentionDot />
        {activation
          ? t(
              'bots.lark.setup.pendingActivationStatus',
              'Waiting for {{org}} to publish the app version…',
              { org }
            )
          : t('bots.lark.setup.pendingStatus', 'Waiting for approval in {{org}}…', { org })}
      </div>
      <CopyFieldRow
        text={
          activation
            ? larkAppSettingsUrl(p.step.region, p.step.app.appId)
            : larkAdminApprovalUrl(p.step.region, p.step.app.appId)
        }
        label={
          activation
            ? t('bots.lark.setup.copyAppSettingsLink', 'Copy app settings link')
            : t('bots.lark.setup.copyAdminLink', 'Copy admin approval link')
        }
      />
      <LarkErrorAlert error={p.step.error} service={p.service} />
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
