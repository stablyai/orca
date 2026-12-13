// @protected-copy: drawn inside the security-surface setup dialog
import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { DingTalkIcon } from '@/components/icons/DingTalkIcon'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botDingTalkCalls } from '@/lib/bot-dingtalk-calls'
import { refreshBotDingTalk } from '@/lib/bot-dingtalk-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { Bot } from '../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { ConnectorSetupHeader, connectorSetupFor } from '../connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { useBotComputerLabel, useBotHostLabel } from '../use-bot-host-label'
import {
  DingTalkConnectedStep,
  DingTalkManualStep,
  DingTalkPairStep,
  DingTalkQrStep,
  DingTalkStartStep
} from './BotDingTalkSetupSteps'
import {
  DINGTALK_SETUP_ERR,
  INITIAL_DINGTALK_SETUP_STEP,
  reduceDingTalkSetupStep,
  type DingTalkSetupStep
} from './dingtalk-setup-step'

const DINGTALK = { id: 'dingtalk', Icon: DingTalkIcon } as const
const MAX_POLL_FAILURES = 3
// DingTalk keeps a code for two hours; the dialog offers a fresh one after ten minutes.
const QR_SHOWN_MS = 10 * 60_000

async function withBusy<T>(setBusy: (busy: boolean) => void, fn: () => Promise<T>): Promise<T> {
  setBusy(true)
  try {
    return await fn()
  } finally {
    setBusy(false)
  }
}

export function BotDingTalkSetupDialog({
  bot,
  open,
  onOpenChange,
  replaceClientId,
  initialStep
}: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Update the secret of a connected robot in place. */
  replaceClientId?: string
  initialStep?: DingTalkSetupStep
}): React.JSX.Element {
  const t = useTranslate()
  useConnectorSetupOpen(open)
  const aside = useSetupStepAside()
  const hostName = useBotHostLabel(bot.hostId)
  const computerLabel =
    useBotComputerLabel(bot.hostId) ?? t('bots.host.thisComputer', 'this computer')
  const startStep: DingTalkSetupStep =
    initialStep ?? (replaceClientId ? { kind: 'manual', error: null } : INITIAL_DINGTALK_SETUP_STEP)
  const [step, dispatch] = useReducer(reduceDingTalkSetupStep, startStep)
  const [busy, setBusy] = useState(false)
  const [remainingMs, setRemainingMs] = useState(0)
  const [poll, setPoll] = useState({ seq: 0, delayMs: 2_000, failures: 0 })
  const sessionIdRef = useRef<string | null>(null)
  const attemptRef = useRef(0)
  const expiresAtRef = useRef(0)
  const calls = botDingTalkCalls(bot.hostId)

  const cancelActiveQr = useCallback(() => {
    attemptRef.current += 1
    const id = sessionIdRef.current
    sessionIdRef.current = null
    if (id) {
      void botDingTalkCalls(bot.hostId).cancelQr({ sessionId: id })
    }
  }, [bot.hostId])
  useEffect(() => cancelActiveQr, [cancelActiveQr])

  const close = () => {
    cancelActiveQr()
    setPoll({ seq: 0, delayMs: 2_000, failures: 0 })
    dispatch({ type: 'reset' })
    onOpenChange(false)
  }

  const startQr = async () => {
    cancelActiveQr()
    const attempt = attemptRef.current
    const res = await withBusy(setBusy, () => calls.startQr({ botId: bot.id }))
    if (attemptRef.current !== attempt) {
      if (res.ok) {
        void calls.cancelQr({ sessionId: res.value.sessionId })
      }
      return
    }
    if (!res.ok) {
      return dispatch({ type: 'error', error: DINGTALK_SETUP_ERR.generic })
    }
    const shownUntil = Math.min(res.value.expiresAt, Date.now() + QR_SHOWN_MS)
    sessionIdRef.current = res.value.sessionId
    expiresAtRef.current = shownUntil
    setRemainingMs(shownUntil - Date.now())
    setPoll({ seq: 1, delayMs: res.value.intervalSec * 1_000, failures: 0 })
    dispatch({ type: 'qr_started', session: res.value })
  }

  const qrSessionId = step.kind === 'qr' ? step.session.sessionId : null
  const qrActive = open && step.kind === 'qr' && !step.expired && step.error === null
  const pairing = open && step.kind === 'pair' ? step.app.clientId : null

  // The countdown while a QR shows, and the owner's pairing message while the pair step waits: the
  // pairing lands on the bot's host, which may be a paired server, so this asks rather than waits.
  useEffect(() => {
    if (!qrActive && !pairing) {
      return undefined
    }
    const attempt = attemptRef.current
    return installWindowVisibilityInterval({
      intervalMs: qrActive ? 1_000 : 2_000,
      run: async () => {
        if (qrActive) {
          const left = Math.max(0, expiresAtRef.current - Date.now())
          setRemainingMs(left)
          if (left === 0) {
            cancelActiveQr()
            dispatch({ type: 'qr_expired' })
          }
          return
        }
        if (!pairing) {
          return
        }
        const calls = botDingTalkCalls(bot.hostId)
        const res = await calls.completePairing({ clientId: pairing })
        if (attemptRef.current !== attempt || !res.ok) {
          return
        }
        if (res.value.paired && res.value.app) {
          void refreshBotHost(bot.hostId)
          void refreshBotDingTalk(bot.hostId)
          dispatch({ type: 'paired', app: res.value.app })
          return
        }
        // Not yet: keep the shown code and connection current, since a code expires or rotates.
        const state = await calls.state()
        const live = state.ok ? state.value.apps.find((app) => app.clientId === pairing) : undefined
        if (attemptRef.current === attempt && live) {
          dispatch({ type: 'pair_updated', app: live })
        }
      }
    })
  }, [bot.hostId, cancelActiveQr, pairing, qrActive])

  useEffect(() => {
    if (!qrActive || !qrSessionId || poll.seq === 0) {
      return undefined
    }
    let alive = true
    const nextPoll = (delayMs: number, failures = 0) =>
      setPoll((q) => ({ seq: q.seq + 1, delayMs, failures }))
    const timer = setTimeout(async () => {
      const res = await botDingTalkCalls(bot.hostId).pollQr({ sessionId: qrSessionId })
      if (!alive) {
        return
      }
      if (!res.ok) {
        if (poll.failures + 1 >= MAX_POLL_FAILURES) {
          // Given up here: the host must stop too, so a late scan can't save credentials.
          cancelActiveQr()
          return dispatch({ type: 'qr_failed', error: DINGTALK_SETUP_ERR.generic })
        }
        return nextPoll(Math.min(30_000, poll.delayMs * 2), poll.failures + 1)
      }
      const v = res.value
      if (v.status === 'pending') {
        return nextPoll(v.nextIntervalSec * 1_000)
      }
      sessionIdRef.current = null
      if (v.status === 'connected') {
        void refreshBotHost(bot.hostId)
        void refreshBotDingTalk(bot.hostId)
        return dispatch({
          type: 'linked',
          app: v.app,
          ...(v.pairingCode ? { pairingCode: v.pairingCode } : {})
        })
      }
      dispatch(
        v.status === 'expired'
          ? { type: 'qr_expired' }
          : {
              type: 'qr_failed',
              error: v.status === 'denied' ? DINGTALK_SETUP_ERR.denied : DINGTALK_SETUP_ERR.generic
            }
      )
    }, poll.delayMs)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [bot.hostId, cancelActiveQr, poll, qrActive, qrSessionId])

  const onManualConnect = async (clientId: string, clientSecret: string) => {
    const res = await withBusy(setBusy, () =>
      calls.connectManual({
        botId: bot.id,
        clientId,
        clientSecret,
        ...(replaceClientId ? { replaceClientId } : {})
      })
    )
    if (!res.ok) {
      return dispatch({
        type: 'error',
        error:
          res.error === DINGTALK_SETUP_ERR.alreadyLinked ? res.error : DINGTALK_SETUP_ERR.generic
      })
    }
    if (res.value.status === 'auth_error') {
      return dispatch({ type: 'error', error: DINGTALK_SETUP_ERR.invalidCredentials })
    }
    void refreshBotHost(bot.hostId)
    void refreshBotDingTalk(bot.hostId)
    dispatch({
      type: 'linked',
      app: res.value.app,
      ...(res.value.pairingCode ? { pairingCode: res.value.pairingCode } : {})
    })
  }

  const service = t('bots.dingtalk.serviceName', 'DingTalk')
  const isCompact = step.kind === 'start' || step.kind === 'qr'
  const title =
    step.kind === 'connected'
      ? t('bots.dingtalk.setup.isIn', '{{name}} is in DingTalk', { name: bot.name })
      : step.kind === 'pair'
        ? t('bots.dingtalk.pair.title', 'Pair your DingTalk account')
        : replaceClientId
          ? t('bots.dingtalk.setup.updateCredentialsTitle', 'Update DingTalk credentials')
          : t('bots.dingtalk.setup.connectBotTitle', 'Connect {{name}} to DingTalk', {
              name: bot.name
            })
  const common = { botName: bot.name, hostLabel: computerLabel, busy, onClose: close }
  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      aside={aside}
      connector={DINGTALK}
      service={service}
      botName={bot.name}
      waiting={qrActive}
      pillAboveWorkspace
      contentClassName={isCompact ? 'sm:max-w-[456px]' : undefined}
    >
      <ConnectorSetupHeader
        connector={DINGTALK}
        title={title}
        intro={step.kind === 'start' ? connectorSetupFor(bot, hostName) : ''}
        done={step.kind === 'connected'}
        line={
          step.kind === 'pair'
            ? step.app.streamState === 'connected'
              ? t('bots.dingtalk.pair.connectedLine', 'Connected · Stream connection is live')
              : step.app.streamState === 'failed'
                ? t(
                    'bots.dingtalk.pair.failedLine',
                    'Not connected · DingTalk refused the connection'
                  )
                : t('bots.dingtalk.pair.connectingLine', 'Connecting to DingTalk…')
            : undefined
        }
      />
      {step.kind === 'start' ? (
        <DingTalkStartStep
          {...common}
          error={step.error}
          onShowQr={() => void startQr()}
          onManual={() => dispatch({ type: 'open_manual' })}
        />
      ) : step.kind === 'qr' ? (
        <DingTalkQrStep
          {...common}
          step={step}
          remainingMs={remainingMs}
          onShowQr={() => void startQr()}
          onManual={() => {
            cancelActiveQr()
            dispatch({ type: 'open_manual' })
          }}
        />
      ) : step.kind === 'manual' ? (
        <DingTalkManualStep
          {...common}
          error={step.error}
          replaceClientId={replaceClientId}
          onConnect={(id, secret) => void onManualConnect(id, secret)}
          onBack={() => dispatch({ type: 'open_start' })}
        />
      ) : step.kind === 'pair' ? (
        <DingTalkPairStep {...common} step={step} />
      ) : (
        <DingTalkConnectedStep
          {...common}
          step={step}
          isLocal={bot.hostId === LOCAL_EXECUTION_HOST_ID}
        />
      )}
    </ConnectorSetupDialog>
  )
}
