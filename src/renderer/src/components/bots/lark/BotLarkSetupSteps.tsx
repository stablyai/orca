// @protected-copy: drawn inside the security-surface setup dialog
import React, { useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import type { LarkRegion } from '../../../../../shared/connector-bot-lark-contract'
import { AttentionDot } from '../AttentionDot'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { BotLarkQrFrame } from './BotLarkQrFrame'
import {
  LARK_SETUP_ERR,
  larkAdminApprovalUrl,
  larkDeveloperConsoleUrl,
  larkManualPermissionsJson,
  larkRegionSupportsQr,
  type LarkSetupStep
} from './lark-setup-step'

const EXPIRY_WARNING_MS = 2 * 60_000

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

function RegionPicker(p: {
  region: LarkRegion
  onPick: (r: LarkRegion) => void
  stacked?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className={p.stacked ? 'flex flex-col gap-2' : 'grid grid-cols-2 gap-2'}
      role="radiogroup"
      aria-label={t('bots.lark.setup.step1Title', 'Choose Feishu or Lark')}
    >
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
  const canQr = larkRegionSupportsQr(p.step.region)
  const qrUrl = p.step.kind === 'qr' ? p.step.session.verificationUriComplete : null
  const showExpiredLink =
    p.step.kind === 'qr' &&
    (p.step.expired || p.step.error !== null || p.remainingMs < EXPIRY_WARNING_MS)
  const manualLabel = t('bots.lark.setup.manualShort', 'Set up manually')
  return (
    <div className="space-y-[18px]">
      {p.step.kind === 'region' ? (
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            {t('bots.lark.setup.step1Title', 'Choose Feishu or Lark')}
          </p>
          <RegionPicker region={p.step.region} onPick={p.onPickRegion} stacked />
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3.5 px-3 pt-1.5 pb-1 text-center">
          <BotLarkQrFrame
            value={p.step.session.verificationUriComplete}
            label={t('bots.lark.setup.step2Title', 'Scan QR code in {{service}}', p)}
          />
          <p className="max-w-[360px] text-[13px] leading-normal text-foreground/90">
            {t(
              'bots.lark.setup.scanLead',
              'Scan with the {{service}} app, or open it in your browser.',
              p
            )}
          </p>
          <p
            role={showExpiredLink ? undefined : 'status'}
            className="-mt-2 inline-flex items-center gap-1.5 text-xs leading-snug text-muted-foreground"
          >
            {showExpiredLink ? (
              <>
                {t('bots.lark.setup.linkExpiredLead', 'Link expired,')}
                <Button
                  type="button"
                  variant="link-underlined"
                  size="inlineText"
                  disabled={p.busy}
                  onClick={p.onShowQr}
                >
                  {t('bots.lark.setup.getNewLink', 'get a new one')}
                </Button>
              </>
            ) : (
              <>
                <Loader2 className="size-3 shrink-0 animate-spin opacity-75" />
                {t('bots.lark.setup.waitingShort', 'Waiting for scan…')}
              </>
            )}
          </p>
        </div>
      )}
      <LarkErrorAlert error={p.step.error} service={p.service} />
      <DialogFooter className="items-center">
        {(qrUrl || canQr) && (
          <Button variant="link-muted" size="inlineText" className="mr-auto" onClick={p.onManual}>
            {manualLabel}
          </Button>
        )}
        <Button variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        {qrUrl ? (
          <div className="inline-flex items-center gap-1.5">
            <CopyTextButton
              text={qrUrl}
              label={t('bots.lark.setup.copyLink', 'Copy link')}
              variant="outline"
              size="icon"
            />
            <Button variant="outline" onClick={() => openAppHttpLink(qrUrl)}>
              {t('bots.lark.setup.openInBrowser', 'Open in browser')}
              <ExternalLink className="size-3.5" />
            </Button>
          </div>
        ) : (
          <Button disabled={canQr && p.busy} onClick={canQr ? p.onShowQr : p.onManual}>
            {canQr && p.busy && <Loader2 className="size-3.5 animate-spin" />}
            {canQr ? t('bots.lark.setup.showQr', 'Show QR code') : manualLabel}
          </Button>
        )}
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
  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed">
        {t(
          'bots.lark.setup.pendingBody',
          '{{org}} requires a {{service}} admin to approve {{name}}’s group-message permission before it can read unmentioned thread replies.',
          { org, service: p.service, name: p.botName }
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
        {t('bots.lark.setup.pendingStatus', 'Waiting for approval in {{org}}…', { org })}
      </div>
      <CopyFieldRow
        text={larkAdminApprovalUrl(p.step.region, p.step.app.appId)}
        label={t('bots.lark.setup.copyAdminLink', 'Copy admin approval link')}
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
          <Button
            type="button"
            variant="link"
            size="inlineText"
            onClick={() => openAppHttpLink(larkDeveloperConsoleUrl(p.step.region))}
          >
            {t('bots.lark.manual.devConsole', 'Open {{service}} Developer Console', p)}
            <ExternalLink className="size-3" />
          </Button>{' '}
          <BotHowToAsk
            text={t(
              'bots.lark.manual.step1Tail',
              'and click <strong>Create Custom App</strong> named <strong>{{name}}</strong>.',
              { name: p.botName, ...HOW_TO_ASK_ESCAPED }
            )}
          />
        </li>
        <li className="space-y-1.5">
          <BotHowToAsk
            text={t(
              'bots.lark.manual.step2',
              'In <strong>Add Features</strong>, enable <strong>Bot</strong>. In <strong>Permissions & Scopes</strong>, batch-import this permissions JSON:'
            )}
          />
          <CopyFieldRow
            text={larkManualPermissionsJson()}
            label={t('bots.lark.manual.copyPermissions', 'Copy permissions JSON')}
          />
        </li>
        <li className="space-y-2">
          <BotHowToAsk
            text={t(
              'bots.lark.manual.step3',
              'In <strong>Credentials & Basic Info</strong>, copy <strong>App ID</strong> and <strong>App Secret</strong>, paste them below, and click <strong>Connect</strong> (the connection must be online before the next step):'
            )}
          />
          <div className="grid grid-cols-2 gap-2.5 text-foreground">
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
              <Label htmlFor="lark-app-secret">
                {t('bots.lark.manual.appSecret', 'App Secret')}
              </Label>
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
        </li>
        <li>
          <BotHowToAsk
            text={t(
              'bots.lark.manual.step4',
              'Back in <strong>Events & Callbacks</strong>: under <strong>Event Configuration</strong>, save <strong>Receive events through persistent connection</strong> and add <code>im.message.receive_v1</code>; under <strong>Callback Configuration</strong>, save <strong>Receive callbacks through persistent connection</strong> and add <code>card.action.trigger</code>.',
              HOW_TO_ASK_ESCAPED
            )}
          />
        </li>
        <li>
          <BotHowToAsk
            text={t(
              'bots.lark.manual.step5',
              'In <strong>Version Management & Release</strong>, click <strong>Create a version</strong>, save, and <strong>Submit for release</strong> (approve as org admin if needed).'
            )}
          />
        </li>
      </ol>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t(
          'bots.lark.manual.storageNote',
          'Stored encrypted on {{host}}. Never sent to Orca Cloud. If Orca cannot read the app owner automatically, it shows a pairing message to DM {{name}}.',
          { host: p.hostLabel, name: p.botName }
        )}
      </p>
      <LarkErrorAlert error={p.step.error} service={p.service} />
      <DialogFooter className="items-center">
        <Button
          type="button"
          variant="link-muted"
          size="inlineText"
          className="mr-auto"
          onClick={p.onUseQr}
        >
          {larkRegionSupportsQr(p.step.region)
            ? t('bots.lark.setup.useQrInstead', 'Use QR code instead')
            : t('bots.lark.manual.back', 'Back')}
        </Button>
        <Button type="button" variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        <Button type="submit" disabled={p.busy || !fields.appId.trim() || !fields.appSecret.trim()}>
          {p.busy && <Loader2 className="size-3.5 animate-spin" />}
          {t('bots.lark.manual.connect', 'Connect')}
        </Button>
      </DialogFooter>
    </form>
  )
}
