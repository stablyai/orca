// @protected-copy: drawn inside the security-surface setup dialog
import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { LarkIcon } from '@/components/icons/LarkIcon'
import { useTranslate } from '@/i18n/use-translate'
import { botLarkCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { Bot } from '../../../../../shared/bot-types'
import type { ConnectorLarkAppStatus } from '../../../../../shared/connector-bot-lark-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { ConnectorSetupHeader, SignedInAs, connectorSetupFor } from '../connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { useBotComputerLabel, useBotHostLabel } from '../use-bot-host-label'
import { LarkConnectedStep, LarkRegionAndQrSteps, larkService } from './BotLarkSetupSteps'
import { LarkManualStep, LarkPairingStep, LarkPendingAdminStep } from './BotLarkSetupFallbacks'
import {
  INITIAL_LARK_SETUP_STEP,
  LARK_SETUP_ERR,
  reduceLarkSetupStep,
  type LarkSetupStep
} from './lark-setup-step'

const LARK = { id: 'lark', Icon: LarkIcon } as const
const MAX_POLL_FAILURES = 3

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
    useBotComputerLabel(bot.hostId) ?? t('bots.lark.setup.thisComputer', 'this computer')
  const [step, dispatch] = useReducer(reduceLarkSetupStep, initialStep)
  const [busy, setBusy] = useState(false)
  const initExp = initialStep.kind === 'qr' ? initialStep.session.expiresAt : 0
  const [remainingMs, setRemainingMs] = useState(() =>
    initExp ? Math.max(0, initExp - Date.now()) : 0
  )
  const [poll, setPoll] = useState({ seq: 0, delayMs: 5_000, failures: 0 })
  const sessionIdRef = useRef<string | null>(null)
  const expiresAtRef = useRef(initExp)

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
    const res = await withBusy(setBusy, () =>
      botLarkCalls(bot.hostId).startQr({ botId: bot.id, region })
    )
    if (!res.ok) {
      dispatch({ type: 'error', error: res.error })
      return
    }
    const { sessionId, expiresInSec, expiresAt, intervalSec } = res.value
    const ttlMs = expiresInSec ? expiresInSec * 1_000 : Math.max(0, expiresAt - Date.now())
    sessionIdRef.current = sessionId
    expiresAtRef.current = Date.now() + ttlMs
    setRemainingMs(ttlMs)
    setPoll({ seq: 1, delayMs: intervalSec * 1_000, failures: 0 })
    dispatch({ type: 'qr_started', session: res.value })
  }
  const qrSessionId = step.kind === 'qr' ? step.session.sessionId : null
  const qrActive = open && step.kind === 'qr' && !step.expired && step.error === null
  const watchApp = step.kind === 'pairing' || step.kind === 'pending-admin' ? step.app : null
  const watchKind = step.kind === 'pairing' || step.kind === 'pending-admin' ? step.kind : null
  useEffect(() => {
    if (!qrActive && (!open || !watchApp || !watchKind)) {
      return undefined
    }
    return installWindowVisibilityInterval({
      intervalMs: qrActive ? 1_000 : watchKind === 'pairing' ? 2_000 : 10_000,
      run: async () => {
        if (qrActive) {
          const left = Math.max(0, expiresAtRef.current - Date.now())
          setRemainingMs(left)
          if (left === 0) {
            dispatch({ type: 'qr_expired' })
          }
          return
        }
        if (watchApp && watchKind === 'pending-admin') {
          await probeApproval(bot.hostId, watchApp, dispatch, false)
        } else if (watchApp) {
          const res = await botLarkCalls(bot.hostId).completePairing({ appId: watchApp.appId })
          if (res.ok && res.value.paired) {
            void refreshBotLark(bot.hostId)
            dispatch({
              type: 'connected',
              app: { ...watchApp, ownerOpenId: res.value.ownerOpenId }
            })
          }
        }
      }
    })
  }, [bot.hostId, open, qrActive, watchApp, watchKind])

  useEffect(() => {
    if (!qrActive || !qrSessionId || poll.seq === 0) {
      return undefined
    }
    let alive = true
    const timer = setTimeout(async () => {
      const res = await botLarkCalls(bot.hostId).pollQr({ sessionId: qrSessionId })
      if (!alive) {
        return
      }
      if (!res.ok) {
        if (poll.failures + 1 >= MAX_POLL_FAILURES) {
          sessionIdRef.current = null
          dispatch({ type: 'qr_failed', error: LARK_SETUP_ERR.generic })
        } else {
          setPoll((q) => ({
            seq: q.seq + 1,
            delayMs: Math.min(30_000, q.delayMs * 2),
            failures: q.failures + 1
          }))
        }
        return
      }
      const v = res.value
      if (v.status === 'pending' || v.status === 'domain_switched') {
        if (v.status === 'domain_switched') {
          dispatch({ type: 'qr_domain_switched', region: v.region })
        }
        setPoll((q) => ({ seq: q.seq + 1, delayMs: v.nextIntervalSec * 1_000, failures: 0 }))
        return
      }
      sessionIdRef.current = null
      if (v.status === 'connected' || v.status === 'pending_admin') {
        void refreshBotLark(bot.hostId)
        dispatch({ type: v.status, app: v.app })
      } else if (v.status === 'expired') {
        dispatch({ type: 'qr_expired' })
      } else if (v.status === 'denied') {
        dispatch({ type: 'qr_failed', error: LARK_SETUP_ERR.denied })
      } else if (v.status === 'error') {
        dispatch({ type: 'qr_failed', error: v.error })
      }
    }, poll.delayMs)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [bot.hostId, poll, qrActive, qrSessionId])

  const service = larkService(t, step.region)
  const sv = { name: bot.name, service }
  const isCompactStep = step.kind === 'region' || step.kind === 'qr'
  const title = isCompactStep
    ? t('bots.lark.setup.connectBotTitle', 'Connect {{name}} to {{service}}', sv)
    : step.kind === 'connected'
      ? t('bots.lark.setup.isIn', '{{name}} is in {{service}}', sv)
      : step.kind === 'pending-admin'
        ? t('bots.lark.setup.pendingTitle', 'Waiting for admin approval')
        : t('bots.lark.setup.connectTitle', 'Connect Feishu / Lark')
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
      botLarkCalls(bot.hostId).disconnect({ botId: bot.id, appId: signedApp.appId })
    )
    if (!res.ok) {
      dispatch({ type: 'error', error: LARK_SETUP_ERR.generic })
      return
    }
    void refreshBotLark(bot.hostId)
    dispatch({ type: 'not_you' })
  }
  const onManualConnect = async (appId: string, appSecret: string) => {
    const req = { botId: bot.id, region: step.region, appId, appSecret }
    const res = await withBusy(setBusy, () => botLarkCalls(bot.hostId).connectManual(req))
    if (!res.ok) {
      dispatch({ type: 'error', error: res.error })
      return
    }
    const v = res.value
    if (v.status === 'auth_error') {
      dispatch({ type: 'error', error: v.error })
      return
    }
    void refreshBotLark(bot.hostId)
    dispatch(
      v.status === 'pairing_needed'
        ? { type: 'pairing_needed', app: v.app, pairingCode: v.pairingCode }
        : { type: v.status, app: v.app }
    )
  }
  const common = { botName: bot.name, hostLabel: computerLabel, busy, onClose: close }
  const pickRegion = (region: 'feishu' | 'lark') => dispatch({ type: 'pick_region', region })
  const body =
    step.kind === 'region' || step.kind === 'qr' ? (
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
      <LarkPairingStep {...common} step={step} />
    )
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
        intro={who || isCompactStep ? '' : connectorSetupFor(bot, hostName)}
        done={step.kind === 'connected'}
        line={
          who ? (
            <SignedInAs who={who} disabled={busy} onNotYou={() => void onNotYou()} />
          ) : undefined
        }
      />
      {body}
    </ConnectorSetupDialog>
  )
}
