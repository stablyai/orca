// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { Check, CheckCircle2, ExternalLink, Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { botLarkCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import type { LarkRegion } from '../../../../../shared/connector-bot-lark-contract'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { ConnectorTryIt } from '../ConnectorTryIt'
import { LarkErrorAlert, type LarkStepCommon } from './BotLarkSetupSteps'
import {
  formatLarkPairingCommand,
  larkAppSettingsUrl,
  larkOpenAppUrl,
  type LarkSetupEvent,
  type LarkSetupStep
} from './lark-setup-step'

function CopyCodeRow(p: { text: string; label: string }): React.JSX.Element {
  return (
    <div className="flex items-center gap-2 rounded-md bg-muted py-1 pr-1 pl-2.5">
      <code title={p.text} className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
        {p.text}
      </code>
      <CopyTextButton text={p.text} label={p.label} />
    </div>
  )
}

function FinishStepBadge(p: { n: number; done: boolean }): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold',
        p.done
          ? 'border-status-success/35 bg-status-success/15 text-status-success'
          : 'border-border bg-muted/75 text-muted-foreground'
      )}
    >
      {p.done ? <Check className="size-3 stroke-[2.75]" /> : p.n}
    </span>
  )
}

export function manualConnectedEvent(
  v: Extract<
    Awaited<ReturnType<ReturnType<typeof botLarkCalls>['connectManual']>>,
    { ok: true }
  >['value']
): LarkSetupEvent {
  if (v.status === 'auth_error') {
    return { type: 'error', error: v.error }
  }
  if (v.status === 'pending_admin') {
    return { type: 'pending_admin', app: v.app }
  }
  return {
    type: 'manual_connected',
    app: v.app,
    connectedAt: Date.now(),
    ...(v.status === 'pairing_needed' ? { pairingCode: v.pairingCode } : {})
  }
}

export async function pollManualFinish(
  hostId: Bot['hostId'],
  step: Extract<LarkSetupStep, { kind: 'manual-finish' }>,
  dispatch: React.Dispatch<LarkSetupEvent>
): Promise<void> {
  const calls = botLarkCalls(hostId)
  if (step.pairingCode) {
    const paired = await calls.completePairing({ appId: step.app.appId })
    if (paired.ok && paired.value.paired) {
      void refreshBotLark(hostId)
      dispatch({
        type: 'first_message_received',
        app: { ...step.app, ownerOpenId: paired.value.ownerOpenId }
      })
      return
    }
  }
  const res = await calls.state()
  if (!res.ok) {
    return
  }
  const live = res.value.apps.find((entry) => entry.appId === step.app.appId)
  if (!live) {
    return
  }
  if (step.pairingCode) {
    if (live.pairingCode && live.pairingCode !== step.pairingCode) {
      dispatch({ type: 'manual_pairing_code_updated', pairingCode: live.pairingCode })
    }
    return
  }
  if (live.lastInboundMessageAt !== undefined && live.lastInboundMessageAt >= step.connectedAt) {
    void refreshBotLark(hostId)
    dispatch({ type: 'first_message_received', app: live })
  }
}

export function LarkConnectedStep(
  p: LarkStepCommon & { region: LarkRegion; error: string | null; isLocal: boolean }
): React.JSX.Element {
  const t = useTranslate()
  const v = { name: p.botName, host: p.hostLabel }
  const dm = t('bots.lark.setup.tryItDmExample', "Summarize today's deploy")
  const grp = t('bots.lark.setup.tryItGroupExample', '@{{name}} check staging logs', v)
  const dmLead = t('bots.lark.setup.tryItDm', 'Direct message {{name}}', v)
  const grpLead = t('bots.lark.setup.tryItGroup', 'or mention in any group {{name}} is in', v)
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
        heading={t('bots.lark.setup.tryIt', 'Try it in {{service}}', { service: p.service })}
        ways={[
          { key: 'dm', lead: dmLead, shown: dm, copy: dm },
          { key: 'group', lead: grpLead, shown: grp, copy: grp }
        ]}
        note={t(
          'bots.lark.setup.doneNote',
          'Only you can ask {{name}} right now. Add people anytime in Connectors.',
          v
        )}
      />
      <p className="text-xs leading-relaxed text-muted-foreground">{awake}</p>
      <LarkErrorAlert error={p.error} service={p.service} />
      <DialogFooter>
        <Button variant="outline" onClick={() => openAppHttpLink(larkOpenAppUrl(p.region))}>
          {t('bots.lark.setup.openService', 'Open in {{service}}', { service: p.service })}
          <ExternalLink className="size-3.5" />
        </Button>
        <Button autoFocus onClick={p.onClose}>
          {t('bots.discord.setup.done', 'Done')}
        </Button>
      </DialogFooter>
    </div>
  )
}

export function LarkManualFinishStep(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'manual-finish' }>
  }
): React.JSX.Element {
  const t = useTranslate()
  const done = p.step.firstMessageReceived
  const settled = done ? 'opacity-60' : undefined
  const sv = { name: p.botName, service: p.service, ...HOW_TO_ASK_ESCAPED }
  const consoleUrl = larkAppSettingsUrl(p.step.region, p.step.app.appId)
  return (
    <div className="space-y-4">
      <ol className="space-y-3.5">
        <li className={cn('flex items-start gap-2.5', settled)}>
          <FinishStepBadge n={1} done={done} />
          <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-muted-foreground">
            <BotHowToAsk
              text={t(
                'bots.lark.manualFinish.step1',
                '<strong>Events & Callbacks → Event configuration:</strong> set Subscription mode to <strong>Receive events through persistent connection</strong>, then <strong>Verify</strong> and <strong>Save</strong>.'
              )}
            />
          </p>
        </li>
        <li className={cn('flex items-start gap-2.5', settled)}>
          <FinishStepBadge n={2} done={done} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              <BotHowToAsk
                text={t(
                  'bots.lark.manualFinish.step2',
                  '<strong>Add Events:</strong> add the message event'
                )}
              />
            </p>
            <CopyCodeRow
              text="im.message.receive_v1"
              label={t('bots.lark.manualFinish.copyMessageEvent', 'Copy im.message.receive_v1')}
            />
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t(
                'bots.lark.manualFinish.step2Hint',
                'Messenger tab → “Message received”, or search the name.'
              )}
            </p>
          </div>
        </li>
        <li className={cn('flex items-start gap-2.5', settled)}>
          <FinishStepBadge n={3} done={done} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              <BotHowToAsk
                text={t(
                  'bots.lark.manualFinish.step3',
                  '<strong>Callback configuration:</strong> choose persistent connection, <strong>Save</strong>, then add'
                )}
              />
            </p>
            <CopyCodeRow
              text="card.action.trigger"
              label={t('bots.lark.manualFinish.copyCallbackEvent', 'Copy card.action.trigger')}
            />
          </div>
        </li>
        <li className={cn('flex items-start gap-2.5', settled)}>
          <FinishStepBadge n={4} done={done} />
          <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-muted-foreground">
            <BotHowToAsk
              text={t(
                'bots.lark.manualFinish.step4',
                '<strong>Version Management & Release:</strong> create a version and publish.'
              )}
            />
          </p>
        </li>
      </ol>
      <div className="border-t border-border pt-3">
        <div className="flex items-start gap-2.5">
          <FinishStepBadge n={5} done={done} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              <BotHowToAsk
                text={
                  p.step.pairingCode && !done
                    ? t(
                        'bots.lark.manualFinish.step5Pairing',
                        '<strong>DM {{name}} in {{service}}</strong> with this code to verify and link your account.',
                        sv
                      )
                    : t(
                        'bots.lark.manualFinish.step5',
                        '<strong>DM {{name}} in {{service}}</strong> to test.',
                        sv
                      )
                }
              />
            </p>
            {p.step.pairingCode && !done ? (
              <CopyCodeRow
                text={formatLarkPairingCommand(p.step.pairingCode)}
                label={t('bots.lark.manual.copyPairingCode', 'Copy pairing message')}
              />
            ) : null}
            <p
              role="status"
              className={cn(
                'inline-flex items-center gap-1.5 text-xs leading-snug',
                done ? 'font-medium text-status-success' : 'text-muted-foreground'
              )}
            >
              {done ? (
                <>
                  <CheckCircle2 className="size-3.5 shrink-0" />
                  {t('bots.lark.manualFinish.received', "Got your first message, you're set.")}
                </>
              ) : (
                <>
                  <Loader2 className="size-3.5 shrink-0 animate-spin opacity-75" />
                  {t('bots.lark.manualFinish.waiting', 'Waiting for your first message…')}
                </>
              )}
            </p>
          </div>
        </div>
      </div>
      <LarkErrorAlert error={p.step.error} service={p.service} />
      <DialogFooter>
        <Button
          variant="outline"
          onClick={() => openAppHttpLink(done ? larkOpenAppUrl(p.step.region) : consoleUrl)}
        >
          {done
            ? t('bots.lark.setup.openService', 'Open in {{service}}', { service: p.service })
            : t('bots.lark.manualFinish.openConsole', 'Open {{service}} Console', {
                service: p.service
              })}
          <ExternalLink className="size-3.5" />
        </Button>
        <Button autoFocus onClick={p.onClose}>
          {t('bots.discord.setup.done', 'Done')}
        </Button>
      </DialogFooter>
    </div>
  )
}
