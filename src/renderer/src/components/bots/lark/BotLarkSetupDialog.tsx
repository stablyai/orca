// @protected-copy: drawn inside the security-surface setup dialog
import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { LarkIcon } from '@/components/icons/LarkIcon'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import type {
  ConnectorLarkAppStatus,
  LarkGroupMode,
  LarkRegion
} from '../../../../../shared/connector-bot-lark-contract'
import {
  LARK_LEGACY_GROUP_MODE,
  LARK_SETUP_DEFAULT_GROUP_MODE
} from '../../../../../shared/connector-bot-lark-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { ConnectorSetupHeader, SignedInAs, connectorSetupFor } from '../connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { useBotComputerLabel, useBotHostLabel } from '../use-bot-host-label'
import {
  LarkConnectedStep,
  LarkManualFinishStep,
  manualConnectedEvent,
  pollManualFinish
} from './BotLarkManualFinishStep'
import { LarkManualStep } from './BotLarkManualStep'
import { LarkPendingAdminStep, LarkRegionAndQrSteps } from './BotLarkSetupSteps'
import {
  INITIAL_LARK_SETUP_STEP,
  LARK_SETUP_ERR,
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

export function BotLarkSetupDialog({
  bot,
  open,
  onOpenChange,
  replaceApp,
  initialStep
}: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Update credentials in place for an existing Lark app without removing it first. */
  replaceApp?: Pick<BotLarkApp, 'appId' | 'region'> & { groupMode?: LarkGroupMode }
  initialStep?: LarkSetupStep
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  useConnectorSetupOpen(open)
  const aside = useSetupStepAside()
  const hostName = useBotHostLabel(bot.hostId)
  const computerLabel =
    useBotComputerLabel(bot.hostId) ?? t('bots.host.thisComputer', 'this computer')
  const startStep: LarkSetupStep =
    initialStep ??
    (replaceApp
      ? {
          kind: 'manual',
          region: replaceApp.region,
          groupMode: replaceApp.groupMode ?? LARK_LEGACY_GROUP_MODE,
          error: null
        }
      : INITIAL_LARK_SETUP_STEP)
  const [step, dispatch] = useReducer(reduceLarkSetupStep, startStep)
  const [busy, setBusy] = useState(false)
  const initExp = startStep.kind === 'qr' ? startStep.session.expiresAt : 0
  const [remainingMs, setRemainingMs] = useState(() =>
    initExp ? Math.max(0, initExp - Date.now()) : 0
  )
  const [poll, setPoll] = useState({ seq: 0, delayMs: 5_000, failures: 0 })
  const sessionIdRef = useRef<string | null>(null)
  const attemptRef = useRef(0)
  const expiresAtRef = useRef(initExp)
  const [replaceAppId, setReplaceAppId] = useState(replaceApp?.appId)
  const calls = botLarkCalls(bot.hostId)
  const cancelActiveQr = useCallback(() => {
    attemptRef.current += 1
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
  const startQr = async (region: 'feishu' | 'lark', groupMode: LarkGroupMode) => {
    cancelActiveQr()
    const attempt = attemptRef.current
    const res = await withBusy(setBusy, () => calls.startQr({ botId: bot.id, region, groupMode }))
    if (attemptRef.current !== attempt) {
      if (res.ok) {
        void calls.cancelQr({ sessionId: res.value.sessionId })
      }
      return
    }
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
  const watch = step.kind === 'pending-admin' || step.kind === 'manual-finish' ? step : null
  useEffect(() => {
    if (!qrActive && (!open || !watch)) {
      return undefined
    }
    const attempt = attemptRef.current
    const guarded: typeof dispatch = (action) => {
      if (attemptRef.current === attempt) {
        dispatch(action)
      }
    }
    return installWindowVisibilityInterval({
      intervalMs: qrActive ? 1_000 : watch?.kind === 'manual-finish' ? 2_000 : 10_000,
      run: async () => {
        if (qrActive) {
          const left = Math.max(0, expiresAtRef.current - Date.now())
          setRemainingMs(left)
          if (left === 0) {
            dispatch({ type: 'qr_expired' })
          }
        } else if (watch?.kind === 'pending-admin') {
          await probeApproval(bot.hostId, watch.app, guarded, false)
        } else if (watch) {
          await pollManualFinish(bot.hostId, watch, guarded)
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
  const updatingCredentials = step.kind === 'manual' && Boolean(replaceAppId)
  const title =
    step.kind === 'connected'
      ? t('bots.lark.setup.isIn', '{{name}} is in {{service}}', sv)
      : step.kind === 'manual-finish'
        ? t('bots.lark.manualFinish.title', 'Finish in {{service}}', { service })
        : step.kind === 'pending-admin'
          ? step.app.activationPending
            ? t(
                'bots.lark.setup.pendingActivationTitle',
                'Waiting for the app version to be published'
              )
            : t('bots.lark.setup.pendingTitle', 'Waiting for admin approval')
          : updatingCredentials
            ? t('bots.lark.setup.updateCredentialsTitle', 'Update {{service}} credentials', {
                service
              })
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
    attemptRef.current += 1
    const res = await withBusy(setBusy, () =>
      calls.disconnect({ botId: bot.id, appId: signedApp.appId })
    )
    if (!res.ok) {
      return dispatch({ type: 'error', error: LARK_SETUP_ERR.generic })
    }
    void refreshBotLark(bot.hostId)
    setReplaceAppId(undefined)
    dispatch({ type: 'not_you' })
  }
  const onManualConnect = async (appId: string, appSecret: string) => {
    const replacing = replaceAppId
    const lockedAppId = replacing ?? appId
    const lockedRegion = replacing && replaceApp ? replaceApp.region : step.region
    const pickedMode = 'groupMode' in step ? step.groupMode : LARK_SETUP_DEFAULT_GROUP_MODE
    const res = await withBusy(setBusy, () =>
      calls.connectManual({
        botId: bot.id,
        region: lockedRegion,
        appId: lockedAppId,
        appSecret,
        // A secret rotation keeps the mode the app was set up with.
        ...(replacing ? {} : { groupMode: pickedMode }),
        ...(replacing ? { replaceAppId: replacing } : {})
      })
    )
    if (!res.ok) {
      return dispatch({ type: 'error', error: res.error })
    }
    const v = res.value
    if (v.status === 'auth_error') {
      return dispatch({ type: 'error', error: v.error })
    }
    setReplaceAppId(undefined)
    void refreshBotHost(bot.hostId)
    void refreshBotLark(bot.hostId)
    if (replacing && v.status !== 'pairing_needed') {
      return dispatch(
        v.status === 'pending_admin'
          ? { type: 'pending_admin', app: v.app }
          : { type: 'connected', app: v.app }
      )
    }
    dispatch(manualConnectedEvent(v))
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
      onOpenAutoFocus={(event) => {
        if (!isCompactStep) {
          return
        }
        event.preventDefault()
        if (event.currentTarget instanceof HTMLElement) {
          event.currentTarget.focus()
        }
      }}
    >
      <ConnectorSetupHeader
        connector={LARK}
        title={title}
        intro={
          who ||
          isCompactStep ||
          step.kind === 'connected' ||
          step.kind === 'manual' ||
          step.kind === 'manual-finish'
            ? ''
            : connectorSetupFor(bot, hostName)
        }
        done={step.kind === 'connected'}
        line={
          step.kind === 'manual-finish' ? (
            t('bots.lark.manualFinish.connectedLine', 'Connected · persistent connection is live')
          ) : who ? (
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
          onPickGroupMode={(groupMode) => dispatch({ type: 'pick_group_mode', groupMode })}
          onShowQr={() => void startQr(step.region, step.groupMode)}
          onManual={() => {
            cancelActiveQr()
            dispatch({ type: 'open_manual' })
          }}
        />
      ) : step.kind === 'connected' ? (
        <LarkConnectedStep
          {...common}
          app={step.app}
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
          replaceAppId={replaceAppId}
          onPickRegion={pickRegion}
          onConnect={(id, sec) => void onManualConnect(id, sec)}
          onUseQr={() => dispatch({ type: 'open_region' })}
        />
      ) : (
        <LarkManualFinishStep {...common} step={step} />
      )}
    </ConnectorSetupDialog>
  )
}
