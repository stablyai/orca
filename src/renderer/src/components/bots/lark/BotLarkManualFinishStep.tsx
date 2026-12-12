// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { Bot } from '../../../../../shared/bot-types'
import {
  LARK_CALLBACKS,
  LARK_TENANT_EVENTS,
  type ConnectorLarkAppStatus,
  type LarkRegion
} from '../../../../../shared/connector-bot-lark-contract'
import { AttentionDot } from '../AttentionDot'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { ConnectorTryIt } from '../ConnectorTryIt'
import { CopyFieldRow, LarkErrorAlert, type LarkStepCommon } from './BotLarkSetupSteps'
import {
  formatLarkPairingCommand,
  larkAdminApprovalUrl,
  larkAppDisplayName,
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

export function manualConnectedEvent(
  v: Extract<
    Awaited<ReturnType<ReturnType<typeof botLarkCalls>['connectManual']>>,
    { ok: true }
  >['value']
): LarkSetupEvent {
  if (v.status === 'auth_error') {
    return { type: 'error', error: v.error }
  }
  // A new manual app is not active until its version is released: the finish steps say how.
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
  const needsPairing = !step.app.ownerOpenId
  if (needsPairing) {
    const paired = await calls.completePairing({ appId: step.app.appId })
    if (paired.ok && paired.value.paired) {
      void refreshBotLark(hostId)
      let live = paired.value.app
      if (!live) {
        const refreshed = await calls.state().catch(() => null)
        live = refreshed?.ok
          ? refreshed.value.apps.find((entry) => entry.appId === step.app.appId)
          : undefined
      }
      dispatch({
        type: 'connected',
        app: { ...step.app, ...live, ownerOpenId: paired.value.ownerOpenId }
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
  if (needsPairing) {
    // Also when the host holds the next code back: a burned code must not stay on screen.
    if (live.pairingCode !== step.pairingCode) {
      dispatch({ type: 'manual_pairing_code_updated', pairingCode: live.pairingCode })
    }
    return
  }
  if (live.lastInboundMessageAt !== undefined && live.lastInboundMessageAt >= step.connectedAt) {
    void refreshBotLark(hostId)
    dispatch({ type: 'connected', app: live })
  }
}

export function LarkConnectedStep(
  p: LarkStepCommon & {
    app: ConnectorLarkAppStatus
    region: LarkRegion
    error: string | null
    isLocal: boolean
  }
): React.JSX.Element {
  const t = useTranslate()
  const appName = larkAppDisplayName(p.app.botName, p.botName)
  const v = { name: p.botName, host: p.hostLabel }
  const tryVars = { name: appName }
  const dm = t('bots.lark.setup.tryItDmExample', "Summarize today's deploy")
  const grp = t('bots.lark.setup.tryItGroupExample', '@{{name}} check staging logs', tryVars)
  const dmLead = t('bots.lark.setup.tryItDm', 'Direct message {{name}}', tryVars)
  const grpLead = t('bots.lark.setup.tryItGroup', 'or mention in any group {{name}} is in', tryVars)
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

export function LarkPendingAdminStep(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'pending-admin' }>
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

export function LarkManualFinishStep(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'manual-finish' }>
  }
): React.JSX.Element {
  const t = useTranslate()
  const appName = larkAppDisplayName(p.step.app.botName, p.botName)
  const sv = { name: appName, service: p.service, ...HOW_TO_ASK_ESCAPED }
  const consoleUrl = larkAppSettingsUrl(p.step.region, p.step.app.appId)
  return (
    <div className="space-y-4">
      <ol className="list-decimal space-y-3 pl-4 text-[13px] leading-relaxed text-muted-foreground marker:text-muted-foreground">
        <li>
          <BotHowToAsk
            text={t(
              'bots.lark.manualFinish.step1',
              '<strong>Events & Callbacks → Event configuration:</strong> set Subscription mode to <strong>Receive events through persistent connection</strong>, then <strong>Verify</strong> and <strong>Save</strong>.'
            )}
          />
        </li>
        <li className="space-y-1.5">
          <BotHowToAsk
            text={t(
              'bots.lark.manualFinish.step2',
              '<strong>Add Events:</strong> add the message event'
            )}
          />
          <CopyCodeRow
            text={LARK_TENANT_EVENTS[0]}
            label={t('bots.lark.manualFinish.copyMessageEvent', 'Copy im.message.receive_v1')}
          />
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t(
              'bots.lark.manualFinish.step2Hint',
              'Messenger tab → “Message received”, or search the name.'
            )}
          </p>
        </li>
        <li className="space-y-1.5">
          <BotHowToAsk
            text={t(
              'bots.lark.manualFinish.step3',
              '<strong>Callback configuration:</strong> choose persistent connection, <strong>Save</strong>, then add'
            )}
          />
          <CopyCodeRow
            text={LARK_CALLBACKS[0]}
            label={t('bots.lark.manualFinish.copyCallbackEvent', 'Copy card.action.trigger')}
          />
        </li>
        <li>
          <BotHowToAsk
            text={t(
              'bots.lark.manualFinish.step4',
              '<strong>Version Management & Release:</strong> create a version and publish.'
            )}
          />
        </li>
        <li className="space-y-1.5">
          <BotHowToAsk
            text={
              !p.step.app.ownerOpenId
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
          {p.step.pairingCode ? (
            <CopyCodeRow
              text={formatLarkPairingCommand(p.step.pairingCode)}
              label={t('bots.lark.manual.copyPairingCode', 'Copy pairing message')}
            />
          ) : !p.step.app.ownerOpenId ? (
            <p className="text-xs leading-snug text-muted-foreground">
              {t('bots.lark.manualFinish.newCodeSoon', 'A new code will appear here shortly.')}
            </p>
          ) : null}
          <p
            role="status"
            className="flex items-center gap-1.5 text-xs leading-snug text-muted-foreground"
          >
            <Loader2 className="size-3 shrink-0 animate-spin opacity-75" />
            {t('bots.lark.manualFinish.waiting', 'Waiting for your first message…')}
          </p>
        </li>
      </ol>
      <LarkErrorAlert error={p.step.error} service={p.service} />
      <DialogFooter>
        <Button variant="outline" onClick={() => openAppHttpLink(consoleUrl)}>
          {t('bots.lark.manualFinish.openConsole', 'Open {{service}} Console', {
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
