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
import type { Bot } from '#shared/bot-types'
import {
  LARK_CALLBACKS,
  LARK_TENANT_EVENTS,
  larkAppOfKey,
  type ConnectorLarkAppStatus,
  type LarkRegion
} from '#shared/connector-bot-lark-contract'
import { ConnectorTryIt } from '../connectors/ConnectorTryIt'
import { LarkErrorAlert, type LarkStepCommon } from './BotLarkSetupSteps'
import { LarkStepRow, LarkSteps } from './LarkSetupStepRows'
import {
  formatLarkPairingCommand,
  larkAppDisplayName,
  larkAppSettingsUrl,
  larkOpenAppUrl,
  type LarkSetupError,
  type LarkSetupEvent,
  type LarkSetupStep
} from './lark-setup-step'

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
  if (live.wsState !== step.app.wsState) {
    dispatch({ type: 'manual_socket_changed', wsState: live.wsState })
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
    error: LarkSetupError | null
    isLocal: boolean
    /** Set up by a teammate: only the bot's owner adds people. */
    teammate: boolean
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
        note={
          p.teammate
            ? t(
                'bots.lark.setup.doneNoteTeammate',
                'Only you can ask {{name}} here right now. The owner can add people in Connectors.',
                v
              )
            : t(
                'bots.lark.setup.doneNote',
                'Only you can ask {{name}} right now. Add people anytime in Connectors.',
                v
              )
        }
      />
      <p className="text-xs leading-relaxed text-muted-foreground">{awake}</p>
      <LarkErrorAlert error={p.error} service={p.service} hostLabel={p.hostLabel} manual />
      <DialogFooter>
        {larkAppOfKey(p.app.appId).serverAddress ? null : (
          <Button variant="outline" onClick={() => openAppHttpLink(larkOpenAppUrl(p.region))}>
            {t('bots.lark.setup.openService', 'Open in {{service}}', { service: p.service })}
            <ExternalLink className="size-3.5" />
          </Button>
        )}
        <Button autoFocus onClick={p.onClose}>
          {t('bots.discord.setup.done', 'Done')}
        </Button>
      </DialogFooter>
    </div>
  )
}

/** The page after Connect: what is left to do in the developer console. */
export function LarkManualFinishStep(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'manual-finish' }>
  }
): React.JSX.Element {
  const t = useTranslate()
  const { app, pairingCode } = p.step
  const name = larkAppDisplayName(app.botName, p.botName)
  return (
    <div className="space-y-4">
      <LarkSteps>
        <LarkStepRow
          n={1}
          title={t('bots.lark.steps.eventsTitle', 'Let messages in')}
          action={
            <CopyTextButton
              showLabel
              variant="outline"
              text={LARK_TENANT_EVENTS[0]}
              label={t('bots.lark.steps.copyEvent', 'Copy event')}
            />
          }
          text={t(
            'bots.lark.steps.events',
            'In <strong>Events & Callbacks</strong>, choose <strong>Receive events through persistent connection</strong>, then <strong>Verify</strong> and <strong>Save</strong>. Under <strong>Add Events</strong>, search for <strong>{{event}}</strong>.',
            { event: LARK_TENANT_EVENTS[0] }
          )}
        />
        <LarkStepRow
          n={2}
          title={t('bots.lark.steps.callbackTitle', 'Let buttons work')}
          action={
            <CopyTextButton
              showLabel
              variant="outline"
              text={LARK_CALLBACKS[0]}
              label={t('bots.lark.steps.copyCallback', 'Copy callback')}
            />
          }
          text={t(
            'bots.lark.steps.callback',
            'In <strong>Callback configuration</strong>, choose persistent connection and <strong>Save</strong>. Then add <strong>{{callback}}</strong>.',
            { callback: LARK_CALLBACKS[0] }
          )}
        />
        <LarkStepRow
          n={3}
          title={t('bots.lark.steps.publishTitle', 'Publish the app')}
          text={t(
            'bots.lark.steps.publish',
            'In <strong>Version Management & Release</strong>, create a version and publish it.'
          )}
        />
        <LarkStepRow
          n={4}
          title={
            app.ownerOpenId
              ? t('bots.lark.steps.testTitle', 'Send {{name}} a message', { name })
              : t('bots.lark.steps.pairTitle', 'Send {{name}} this message in {{service}}', {
                  name,
                  service: p.service
                })
          }
          action={
            pairingCode ? (
              <CopyTextButton
                showLabel
                variant="outline"
                text={formatLarkPairingCommand(pairingCode)}
                label={t('bots.lark.steps.copyMessage', 'Copy message')}
              />
            ) : null
          }
        >
          <div className="space-y-2">
            {pairingCode ? (
              <p className="font-mono text-sm select-text">
                {formatLarkPairingCommand(pairingCode)}
              </p>
            ) : app.ownerOpenId ? null : (
              <p className="text-xs text-muted-foreground">
                {t('bots.lark.manualFinish.newCodeSoon', 'A new code will appear here shortly.')}
              </p>
            )}
            <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3 shrink-0 animate-spin" />
              {t('bots.lark.manualFinish.waiting', 'Waiting for your first message…')}
            </p>
          </div>
        </LarkStepRow>
      </LarkSteps>
      <LarkErrorAlert error={p.step.error} service={p.service} hostLabel={p.hostLabel} manual />
      <DialogFooter>
        <Button
          variant="outline"
          onClick={() => openAppHttpLink(larkAppSettingsUrl(p.step.region, app.appId))}
        >
          {t('bots.lark.manualFinish.openConsole', 'Open {{service}} Console', p)}
          <ExternalLink className="size-3.5" />
        </Button>
        <Button autoFocus onClick={p.onClose}>
          {t('bots.discord.setup.done', 'Done')}
        </Button>
      </DialogFooter>
    </div>
  )
}
