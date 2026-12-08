// @protected-copy: drawn inside the security-surface setup dialog
import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { LarkIcon } from '@/components/icons/LarkIcon'
import { useTranslate } from '@/i18n/use-translate'
import { botLarkCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { Bot } from '../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { ConnectorSetupHeader, SignedInAs, connectorSetupFor } from '../connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { useBotComputerLabel, useBotHostLabel } from '../use-bot-host-label'
import { LarkConnectedStep, LarkRegionAndQrSteps } from './BotLarkSetupSteps'
import { LarkManualStep, LarkPairingStep, LarkPendingAdminStep } from './BotLarkSetupFallbacks'
import { INITIAL_LARK_SETUP_STEP, reduceLarkSetupStep } from './lark-setup-step'

const LARK = { id: 'lark', Icon: LarkIcon } as const

export function BotLarkSetupDialog({
  bot,
  open,
  onOpenChange
}: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  useConnectorSetupOpen(open)
  const aside = useSetupStepAside()
  const hostName = useBotHostLabel(bot.hostId)
  const computerLabel =
    useBotComputerLabel(bot.hostId) ?? t('bots.lark.setup.thisComputer', 'this computer')
  const [step, dispatch] = useReducer(reduceLarkSetupStep, INITIAL_LARK_SETUP_STEP)
  const [busy, setBusy] = useState(false)
  const [remainingMs, setRemainingMs] = useState(0)
  const [pollAttempt, setPollAttempt] = useState({ seq: 0, delayMs: 5_000 })
  const sessionIdRef = useRef<string | null>(null)

  const cancelActiveQr = useCallback(() => {
    const id = sessionIdRef.current
    sessionIdRef.current = null
    if (id) {
      void botLarkCalls(bot.hostId).cancelQr({ sessionId: id })
    }
  }, [bot.hostId])

  const close = useCallback(() => {
    cancelActiveQr()
    onOpenChange(false)
  }, [cancelActiveQr, onOpenChange])

  const startQr = useCallback(
    async (region: 'feishu' | 'lark') => {
      cancelActiveQr()
      setBusy(true)
      const res = await botLarkCalls(bot.hostId).startQr({ botId: bot.id, region })
      setBusy(false)
      if (!res.ok) {
        dispatch({ type: 'error', error: res.error })
        return
      }
      sessionIdRef.current = res.value.sessionId
      setRemainingMs(Math.max(0, res.value.expiresAt - Date.now()))
      setPollAttempt({ seq: 1, delayMs: res.value.intervalSec * 1_000 })
      dispatch({ type: 'qr_started', session: res.value })
    },
    [bot.hostId, bot.id, cancelActiveQr]
  )

  useEffect(() => {
    if (!open || step.kind !== 'qr' || step.expired) {
      return undefined
    }
    return installWindowVisibilityInterval({
      intervalMs: 1_000,
      run: () => {
        const left = Math.max(0, step.session.expiresAt - Date.now())
        setRemainingMs(left)
        if (left === 0) {
          dispatch({ type: 'qr_expired' })
        }
      }
    })
  }, [open, step])

  useEffect(() => {
    if (!open || step.kind !== 'qr' || step.expired || pollAttempt.seq === 0) {
      return undefined
    }
    let alive = true
    const timer = setTimeout(() => {
      void botLarkCalls(bot.hostId)
        .pollQr({ sessionId: step.session.sessionId })
        .then((res) => {
          if (!alive) {
            return
          }
          if (!res.ok) {
            dispatch({ type: 'qr_failed', error: res.error })
          } else if (res.value.status === 'pending') {
            const nextDelayMs = res.value.nextIntervalSec * 1_000
            setPollAttempt((prev) => ({ seq: prev.seq + 1, delayMs: nextDelayMs }))
          } else if (res.value.status === 'domain_switched') {
            const nextDelayMs = res.value.nextIntervalSec * 1_000
            dispatch({ type: 'qr_domain_switched', region: res.value.region })
            setPollAttempt((prev) => ({ seq: prev.seq + 1, delayMs: nextDelayMs }))
          } else if (res.value.status === 'expired') {
            dispatch({ type: 'qr_expired' })
          } else if (res.value.status === 'connected' || res.value.status === 'pending_admin') {
            sessionIdRef.current = null
            void refreshBotLark(bot.hostId)
            dispatch({ type: res.value.status, app: res.value.app })
          } else if (res.value.status === 'denied') {
            dispatch({ type: 'qr_failed', error: res.value.message ?? 'denied' })
          } else if (res.value.status === 'error') {
            dispatch({ type: 'qr_failed', error: res.value.message ?? res.value.error })
          }
        })
    }, pollAttempt.delayMs)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [bot.hostId, open, pollAttempt, step])

  useEffect(() => {
    if (!open || step.kind !== 'pairing') {
      return undefined
    }
    return installWindowVisibilityInterval({
      intervalMs: 2_000,
      run: () => {
        void botLarkCalls(bot.hostId)
          .completePairing({ appId: step.app.appId })
          .then((res) => {
            if (res.ok && res.value.paired) {
              void refreshBotLark(bot.hostId)
              dispatch({
                type: 'connected',
                app: { ...step.app, ownerOpenId: res.value.ownerOpenId }
              })
            }
          })
      }
    })
  }, [bot.hostId, open, step])

  const service =
    step.region === 'feishu'
      ? t('bots.lark.service.feishu', 'Feishu')
      : t('bots.lark.service.lark', 'Lark')
  const headerTitle =
    step.kind === 'qr'
      ? t('bots.lark.setup.addTitle', 'Add {{name}} to {{service}}', { name: bot.name, service })
      : step.kind === 'connected'
        ? t('bots.lark.setup.isIn', '{{name}} is in {{service}}', { name: bot.name, service })
        : step.kind === 'pending-admin'
          ? t('bots.lark.setup.pendingTitle', 'Waiting for admin approval')
          : t('bots.lark.setup.connectTitle', 'Connect Feishu / Lark')
  const signedInWho =
    step.kind === 'connected' || step.kind === 'pending-admin'
      ? step.app.ownerName
        ? step.app.tenantName
          ? `${step.app.ownerName} in ${step.app.tenantName}`
          : step.app.ownerName
        : (step.app.tenantName ?? service)
      : null

  const onNotYou = async (): Promise<void> => {
    if (step.kind !== 'connected' && step.kind !== 'pending-admin') {
      return
    }
    setBusy(true)
    await botLarkCalls(bot.hostId).disconnect({ botId: bot.id, appId: step.app.appId })
    void refreshBotLark(bot.hostId)
    setBusy(false)
    dispatch({ type: 'not_you' })
  }

  const onCheckApproval = () => {
    if (step.kind !== 'pending-admin') {
      return
    }
    setBusy(true)
    void botLarkCalls(bot.hostId)
      .checkApproval({ appId: step.app.appId })
      .then((res) => {
        setBusy(false)
        if (!res.ok) {
          dispatch({ type: 'error', error: res.error })
        } else if (res.value.status === 'connected') {
          void refreshBotLark(bot.hostId)
          dispatch({
            type: 'connected',
            app: { ...step.app, groupMsgStatus: res.value.groupMsgStatus }
          })
        }
      })
  }

  const onManualConnect = (appId: string, appSecret: string) => {
    setBusy(true)
    void botLarkCalls(bot.hostId)
      .connectManual({ botId: bot.id, region: step.region, appId, appSecret })
      .then((res) => {
        setBusy(false)
        if (!res.ok) {
          dispatch({ type: 'error', error: res.error })
          return
        }
        if (res.value.status === 'auth_error') {
          dispatch({ type: 'error', error: res.value.error })
          return
        }
        void refreshBotLark(bot.hostId)
        if (res.value.status === 'pairing_needed') {
          dispatch({
            type: 'pairing_needed',
            app: res.value.app,
            pairingCode: res.value.pairingCode
          })
        } else {
          dispatch({ type: res.value.status, app: res.value.app })
        }
      })
  }

  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      aside={aside}
      connector={LARK}
      service={service}
      botName={bot.name}
      waiting={step.kind === 'qr' && !step.expired}
      pillAboveWorkspace
    >
      <ConnectorSetupHeader
        connector={LARK}
        title={headerTitle}
        intro={signedInWho ? '' : connectorSetupFor(bot, hostName)}
        done={step.kind === 'connected'}
        line={
          signedInWho ? (
            <SignedInAs who={signedInWho} disabled={busy} onNotYou={() => void onNotYou()} />
          ) : undefined
        }
      />
      {step.kind === 'region' || step.kind === 'qr' ? (
        <LarkRegionAndQrSteps
          botName={bot.name}
          hostLabel={computerLabel}
          step={step}
          busy={busy}
          remainingMs={remainingMs}
          onPickRegion={(region) => dispatch({ type: 'pick_region', region })}
          onShowQr={() => void startQr(step.region)}
          onRefreshQr={() => void startQr(step.region)}
          onManual={() => {
            cancelActiveQr()
            dispatch({ type: 'open_manual' })
          }}
          onClose={close}
        />
      ) : step.kind === 'connected' ? (
        <LarkConnectedStep
          botName={bot.name}
          region={step.region}
          isLocal={bot.hostId === LOCAL_EXECUTION_HOST_ID}
          hostLabel={computerLabel}
          onDone={close}
        />
      ) : step.kind === 'pending-admin' ? (
        <LarkPendingAdminStep
          botName={bot.name}
          step={step}
          busy={busy}
          onCheckAgain={onCheckApproval}
          onClose={close}
        />
      ) : step.kind === 'manual' ? (
        <LarkManualStep
          botName={bot.name}
          hostLabel={computerLabel}
          step={step}
          busy={busy}
          onPickRegion={(region) => dispatch({ type: 'pick_region', region })}
          onConnect={onManualConnect}
          onUseQr={() => dispatch({ type: 'open_region' })}
          onClose={close}
        />
      ) : (
        <LarkPairingStep botName={bot.name} step={step} onClose={close} />
      )}
    </ConnectorSetupDialog>
  )
}
