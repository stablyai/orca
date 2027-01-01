// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { ExternalLink, Eye, EyeOff, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { WECOM_AIBOT_CONSOLE_URL } from '#shared/connector-bot-wecom-contract'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { CopyFieldRow } from '../lark/BotLarkSetupSteps'

export function WeComCredentialsIntroSteps({ botName }: { botName: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <ol className="list-decimal space-y-1.5 pl-4 text-[13px] leading-relaxed text-muted-foreground">
      <li>
        <Button
          type="button"
          variant="link"
          size="inlineText"
          onClick={() => openAppHttpLink(WECOM_AIBOT_CONSOLE_URL)}
        >
          {t('bots.wecom.setup.openConsole', 'Open WeCom Admin Console')}
          <ExternalLink className="size-3" />
        </Button>{' '}
        <BotHowToAsk
          text={t(
            'bots.wecom.setup.step1Tail',
            '→ <strong>智能机器人</strong> (Smart Bots) → create a bot named <strong>{{name}}</strong>.',
            { name: botName, ...HOW_TO_ASK_ESCAPED }
          )}
        />
      </li>
      <li>
        <BotHowToAsk
          text={t(
            'bots.wecom.setup.step2',
            'Choose <strong>API 模式</strong> (API mode) → <strong>长连接</strong> (WebSocket long connection), then copy the <strong>BotID</strong> and <strong>Secret</strong>.'
          )}
        />
      </li>
    </ol>
  )
}

export function WeComSecretField(p: {
  secret: string
  showSecret: boolean
  busy: boolean
  invalid: boolean
  onSecretChange: (value: string) => void
  onToggleShowSecret: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-1">
      <Label htmlFor="wecom-secret">{t('bots.wecom.setup.secretLabel', 'Secret')}</Label>
      <div className="relative">
        <Input
          id="wecom-secret"
          type={p.showSecret ? 'text' : 'password'}
          value={p.secret}
          onChange={(e) => p.onSecretChange(e.target.value)}
          placeholder={t('bots.wecom.setup.secretPlaceholder', 'Paste Secret')}
          autoComplete="off"
          adornment="trailing"
          aria-invalid={p.invalid ? true : undefined}
          disabled={p.busy}
        />
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          className="absolute top-1/2 right-1.5 -translate-y-1/2"
          aria-label={
            p.showSecret
              ? t('bots.wecom.setup.hideSecret', 'Hide Secret')
              : t('bots.wecom.setup.showSecret', 'Show Secret')
          }
          onClick={p.onToggleShowSecret}
        >
          {p.showSecret ? <EyeOff /> : <Eye />}
        </Button>
      </div>
    </div>
  )
}

export function WeComCredentialsFooter(p: {
  busy: boolean
  replaceBotWid?: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DialogFooter>
      <Button type="button" variant="ghost" onClick={p.onClose} disabled={p.busy}>
        {t('common.cancel', 'Cancel')}
      </Button>
      <Button type="submit" disabled={p.busy}>
        {p.busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
        {p.replaceBotWid
          ? t('bots.wecom.setup.saveAndReconnect', 'Save & reconnect')
          : t('bots.wecom.setup.connectButton', 'Connect')}
      </Button>
    </DialogFooter>
  )
}

export function WeComClaimStepBody(p: {
  code: string
  timedOut: boolean
  busy: boolean
  onBack: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-lg border border-border bg-card p-3">
        <p className="text-xs font-medium text-foreground">
          {t('bots.wecom.setup.pairingCodeLabel', 'Your pairing code')}
        </p>
        <p className="font-mono text-xl font-semibold tracking-wider text-foreground">{p.code}</p>
        <CopyFieldRow text={p.code} label={t('bots.wecom.setup.copyCode', 'Copy pairing code')} />
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t(
          'bots.wecom.setup.claimInstructions',
          'Open a direct message with this Smart Bot in WeCom and send the pairing code above (valid for 10 minutes). Orca will detect the claim automatically.'
        )}
      </p>
      {p.timedOut ? (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'bots.wecom.setup.claimTimedOut',
            'Pairing timed out after 10 minutes. Close this window and click Retry connection on the card to get a fresh code.'
          )}
        </p>
      ) : (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {t('bots.wecom.setup.waitingClaim', 'Waiting for pairing code in WeCom…')}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={p.onBack} disabled={p.busy}>
          {t('bots.wecom.setup.back', 'Back')}
        </Button>
        <Button type="button" variant="outline" onClick={p.onClose}>
          {t('bots.wecom.setup.finishLater', 'Finish later')}
        </Button>
      </DialogFooter>
    </div>
  )
}

export function WeComDoneStepBody(p: { botName: string; onDone: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-4">
      <p className="text-sm text-foreground">
        {t(
          'bots.wecom.setup.doneNote',
          '{{name}} is connected to {{service}} and can now receive messages from its owner and invited people.',
          { name: p.botName, service: t('bots.wecom.serviceName', 'WeCom') }
        )}
      </p>
      <DialogFooter>
        <Button type="button" onClick={p.onDone}>
          {t('bots.wecom.setup.doneButton', 'Done')}
        </Button>
      </DialogFooter>
    </div>
  )
}
