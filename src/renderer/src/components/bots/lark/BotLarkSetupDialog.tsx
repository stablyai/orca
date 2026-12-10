// @protected-copy: drawn inside the security-surface setup dialog
import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { LarkIcon } from '@/components/icons/LarkIcon'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { botLarkCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  ConnectorLarkAppStatus,
  LarkRegion
} from '../../../../../shared/connector-bot-lark-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { ConnectorTryIt } from '../ConnectorTryIt'
import {
  ConnectWaiting,
  ConnectorSetupHeader,
  SignedInAs,
  connectorSetupFor
} from '../connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { useBotComputerLabel, useBotHostLabel } from '../use-bot-host-label'
import {
  CopyFieldRow,
  LarkErrorAlert,
  LarkManualStep,
  LarkPendingAdminStep,
  LarkRegionAndQrSteps,
  type LarkStepCommon
} from './BotLarkSetupSteps'
import {
  INITIAL_LARK_SETUP_STEP,
  LARK_SETUP_ERR,
  formatLarkPairingCommand,
  larkOpenAppUrl,
  reduceLarkSetupStep,
  type LarkSetupStep
} from './lark-setup-step'

const LARK = { id: 'lark', Icon: LarkIcon } as const
const MAX_POLL_FAILURES = 3

function qrExpiryWindow(s: { expiresInSec?: number; expiresAt: number }): [number, number] {
  const now = Date.now()
  const ttlMs = s.expiresInSec ? s.expiresInSec * 1_000 : Math.max(0, s.expiresAt - now)
  return [ttlMs, now + ttlMs]
}

async function withBusy<T>(setBusy: (busy: boolean) => void, fn: () => Promise<T>): Promise<T> {
  setBusy(true)
  try {
    return await fn()
  } finally {
    setBusy(false)
  }
}

async function probeApproval(
  hostId: Bot['hostId'],
  target: ConnectorLarkAppStatus,
  dispatch: React.Dispatch<Parameters<typeof reduceLarkSetupStep>[1]>,
  showError: boolean
): Promise<void> {
  const res = await botLarkCalls(hostId).checkApproval({ appId: target.appId })
  if (!res.ok && showError) {
    dispatch({ type: 'error', error: res.error })
  } else if (res.ok && res.value.status === 'connected') {
    void refreshBotLark(hostId)
    dispatch({ type: 'connected', app: { ...target, groupMsgStatus: res.value.groupMsgStatus } })
  }
}

function LarkConnectedStep(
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

export function BotLarkSetupDialog({
  bot,
  open,
  onOpenChange,
  initialStep = INITIAL_LARK_SETUP_STEP
}: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
  initialStep?: LarkSetupStep
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  useConnectorSetupOpen(open)
  const aside = useSetupStepAside()
  const hostName = useBotHostLabel(bot.hostId)
  const computerLabel =
    useBotComputerLabel(bot.hostId) ?? t('bots.host.thisComputer', 'this computer')
  const [step, dispatch] = useReducer(reduceLarkSetupStep, initialStep)
  const [busy, setBusy] = useState(false)
  const initExp = initialStep.kind === 'qr' ? initialStep.session.expiresAt : 0
  const [remainingMs, setRemainingMs] = useState(() =>
    initExp ? Math.max(0, initExp - Date.now()) : 0
  )
  const [poll, setPoll] = useState({ seq: 0, delayMs: 5_000, failures: 0 })
  const sessionIdRef = useRef<string | null>(null)
  const expiresAtRef = useRef(initExp)
  const calls = botLarkCalls(bot.hostId)
  const cancelActiveQr = useCallback(() => {
    const id = sessionIdRef.current
    sessionIdRef.current = null
    if (id) {
      void botLarkCalls(bot.hostId).cancelQr({ sessionId: id })
    }
  }, [bot.hostId])
  useEffect(() => cancelActiveQr, [cancelActiveQr])

  const close = () => {
    cancelActiveQr()
    setPoll({ seq: 0, delayMs: 5_000, failures: 0 })
    dispatch({ type: 'reset' })
    onOpenChange(false)
  }
  const startQr = async (region: 'feishu' | 'lark') => {
    cancelActiveQr()
    const res = await withBusy(setBusy, () => calls.startQr({ botId: bot.id, region }))
    if (!res.ok) {
      return dispatch({ type: 'error', error: res.error })
    }
    const [ttlMs, expAt] = qrExpiryWindow(res.value)
    sessionIdRef.current = res.value.sessionId
    expiresAtRef.current = expAt
    setRemainingMs(ttlMs)
    setPoll({ seq: 1, delayMs: res.value.intervalSec * 1_000, failures: 0 })
    dispatch({ type: 'qr_started', session: res.value })
  }

  const qrSessionId = step.kind === 'qr' ? step.session.sessionId : null
  const qrActive = open && step.kind === 'qr' && !step.expired && step.error === null
  const watch = step.kind === 'pairing' || step.kind === 'pending-admin' ? step : null
  useEffect(() => {
    if (!qrActive && (!open || !watch)) {
      return undefined
    }
    return installWindowVisibilityInterval({
      intervalMs: qrActive ? 1_000 : watch?.kind === 'pairing' ? 2_000 : 10_000,
      run: async () => {
        if (qrActive) {
          const left = Math.max(0, expiresAtRef.current - Date.now())
          setRemainingMs(left)
          if (left === 0) {
            dispatch({ type: 'qr_expired' })
          }
        } else if (watch?.kind === 'pending-admin') {
          await probeApproval(bot.hostId, watch.app, dispatch, false)
        } else if (watch) {
          const res = await botLarkCalls(bot.hostId).completePairing({ appId: watch.app.appId })
          if (res.ok && res.value.paired) {
            void refreshBotLark(bot.hostId)
            dispatch({
              type: 'connected',
              app: { ...watch.app, ownerOpenId: res.value.ownerOpenId }
            })
          }
        }
      }
    })
  }, [bot.hostId, open, qrActive, watch])

  useEffect(() => {
    if (!qrActive || !qrSessionId || poll.seq === 0) {
      return undefined
    }
    let alive = true
    const nextPoll = (delayMs: number, failures = 0) =>
      setPoll((q) => ({ seq: q.seq + 1, delayMs, failures }))
    const timer = setTimeout(async () => {
      const res = await botLarkCalls(bot.hostId).pollQr({ sessionId: qrSessionId })
      if (!alive) {
        return
      }
      if (!res.ok) {
        if (poll.failures + 1 >= MAX_POLL_FAILURES) {
          sessionIdRef.current = null
          return dispatch({ type: 'qr_failed', error: LARK_SETUP_ERR.generic })
        }
        return nextPoll(Math.min(30_000, poll.delayMs * 2), poll.failures + 1)
      }
      const v = res.value
      if (v.status === 'pending' || v.status === 'domain_switched') {
        if (v.status === 'domain_switched') {
          dispatch({ type: 'qr_domain_switched', region: v.region })
        }
        return nextPoll(v.nextIntervalSec * 1_000)
      }
      sessionIdRef.current = null
      if (v.status === 'connected' || v.status === 'pending_admin') {
        void refreshBotLark(bot.hostId)
        return dispatch({ type: v.status, app: v.app })
      }
      dispatch(
        v.status === 'expired'
          ? { type: 'qr_expired' }
          : { type: 'qr_failed', error: v.status === 'error' ? v.error : LARK_SETUP_ERR.denied }
      )
    }, poll.delayMs)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [bot.hostId, poll, qrActive, qrSessionId])

  const service =
    step.region === 'feishu'
      ? t('bots.lark.service.feishu', 'Feishu')
      : t('bots.lark.service.lark', 'Lark')
  const sv = { name: bot.name, service }
  const isCompactStep = step.kind === 'region' || step.kind === 'qr'
  const title =
    step.kind === 'connected'
      ? t('bots.lark.setup.isIn', '{{name}} is in {{service}}', sv)
      : step.kind === 'pending-admin'
        ? t('bots.lark.setup.pendingTitle', 'Waiting for admin approval')
        : t('bots.lark.setup.connectBotTitle', 'Connect {{name}} to {{service}}', sv)
  const signedApp = step.kind === 'connected' || step.kind === 'pending-admin' ? step.app : null
  const who =
    signedApp?.ownerName && signedApp.tenantName
      ? t('bots.lark.setup.signedInInOrg', '{{owner}} in {{org}}', {
          owner: signedApp.ownerName,
          org: signedApp.tenantName
        })
      : (signedApp?.ownerName ?? signedApp?.tenantName ?? null)

  const onNotYou = async () => {
    if (!signedApp) {
      return
    }
    const ok = await confirm({
      title: t('bots.lark.setup.disconnectTitle', 'Disconnect {{service}}?', sv),
      description: t(
        'bots.lark.setup.disconnectDescription',
        'This removes {{name}}’s {{service}} app from this host so you can connect another account.',
        sv
      ),
      confirmLabel: t('bots.lark.setup.disconnectConfirm', 'Disconnect'),
      confirmVariant: 'destructive'
    })
    if (!ok) {
      return
    }
    const res = await withBusy(setBusy, () =>
      calls.disconnect({ botId: bot.id, appId: signedApp.appId })
    )
    if (!res.ok) {
      return dispatch({ type: 'error', error: LARK_SETUP_ERR.generic })
    }
    void refreshBotLark(bot.hostId)
    dispatch({ type: 'not_you' })
  }
  const onManualConnect = async (appId: string, appSecret: string) => {
    const res = await withBusy(setBusy, () =>
      calls.connectManual({ botId: bot.id, region: step.region, appId, appSecret })
    )
    if (!res.ok) {
      return dispatch({ type: 'error', error: res.error })
    }
    const v = res.value
    if (v.status === 'auth_error') {
      return dispatch({ type: 'error', error: v.error })
    }
    void refreshBotLark(bot.hostId)
    dispatch(
      v.status === 'pairing_needed'
        ? { type: 'pairing_needed', app: v.app, pairingCode: v.pairingCode }
        : { type: v.status, app: v.app }
    )
  }
  const common = { botName: bot.name, hostLabel: computerLabel, service, busy, onClose: close }
  const pickRegion = (region: LarkRegion) => dispatch({ type: 'pick_region', region })
  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      aside={aside}
      connector={LARK}
      service={service}
      botName={bot.name}
      waiting={qrActive}
      pillAboveWorkspace
      contentClassName={isCompactStep ? 'sm:max-w-[456px]' : undefined}
    >
      <ConnectorSetupHeader
        connector={LARK}
        title={title}
        intro={
          who || isCompactStep || step.kind === 'manual' ? '' : connectorSetupFor(bot, hostName)
        }
        done={step.kind === 'connected'}
        line={
          who ? (
            <SignedInAs who={who} disabled={busy} onNotYou={() => void onNotYou()} />
          ) : undefined
        }
      />
      {step.kind === 'region' || step.kind === 'qr' ? (
        <LarkRegionAndQrSteps
          {...common}
          step={step}
          remainingMs={remainingMs}
          onPickRegion={pickRegion}
          onShowQr={() => void startQr(step.region)}
          onManual={() => {
            cancelActiveQr()
            dispatch({ type: 'open_manual' })
          }}
        />
      ) : step.kind === 'connected' ? (
        <LarkConnectedStep
          {...common}
          region={step.region}
          error={step.error}
          isLocal={bot.hostId === LOCAL_EXECUTION_HOST_ID}
        />
      ) : step.kind === 'pending-admin' ? (
        <LarkPendingAdminStep
          {...common}
          step={step}
          onCheckAgain={() =>
            void withBusy(setBusy, () => probeApproval(bot.hostId, step.app, dispatch, true))
          }
        />
      ) : step.kind === 'manual' ? (
        <LarkManualStep
          {...common}
          step={step}
          onPickRegion={pickRegion}
          onConnect={(id, sec) => void onManualConnect(id, sec)}
          onUseQr={() => dispatch({ type: 'open_region' })}
        />
      ) : (
        <div className="space-y-4">
          <p className="text-sm leading-relaxed">
            {t(
              'bots.lark.manual.pairingPrompt',
              'Send this message in a direct message to {{name}} in {{service}} so Orca knows you own the app.',
              sv
            )}
          </p>
          <CopyFieldRow
            text={formatLarkPairingCommand(step.pairingCode)}
            label={t('bots.lark.manual.copyPairingCode', 'Copy pairing message')}
          />
          <ConnectWaiting
            label={t('bots.lark.manual.waitingPairing', 'Waiting for code from {{service}}…', {
              service
            })}
            onCancel={close}
          />
        </div>
      )}
    </ConnectorSetupDialog>
  )
}
