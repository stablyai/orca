// @protected-copy: drawn inside the security-surface setup dialog
import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { Button } from '@/components/ui/button'
import { LarkIcon } from '@/components/icons/LarkIcon'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { useBotHostHas } from '@/lib/bot-host-status'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  BOTS_LARK_ACCOUNT_SCAN_RUNTIME_CAPABILITY,
  BOTS_LARK_SERVER_ADDRESS_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import type { Bot, BotLarkApp } from '#shared/bot-types'
import type { LarkRegion } from '#shared/connector-bot-lark-contract'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  ConnectorSetupHeader,
  SignedInAs,
  connectorSetupFor
} from '../connectors/connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connectors/connector-setup-surface'
import { useBotComputerLabel, useBotHostLabel } from '../hosts/use-bot-host-label'
import {
  LarkConnectedStep,
  LarkManualFinishStep,
  manualConnectedEvent,
  pollManualFinish
} from './BotLarkManualFinishStep'
import {
  EMPTY_LARK_MANUAL_DRAFT,
  LarkManualSteps,
  type LarkManualDraft
} from './BotLarkManualSteps'
import { LarkUpdateCredentialsStep } from './BotLarkUpdateCredentialsStep'
import {
  LarkPendingAdminStep,
  LarkPendingEnableStep,
  LarkRegionAndQrSteps
} from './BotLarkSetupSteps'
import { probeLarkApproval, type PendingApprovalStep } from './lark-approval-probe'
import { findDuplicateLarkAppError, larkAppAlreadyLinkedErrorForHost } from './lark-duplicate-app'
import {
  INITIAL_LARK_SETUP_STEP,
  LARK_SETUP_ERR,
  larkHostSetupError,
  larkRegionSupportsQr,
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

export function BotLarkSetupDialog(p: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Update credentials in place for an existing Lark app without removing it first. */
  replaceApp?: Pick<BotLarkApp, 'appId' | 'region'> & { serverAddress?: string }
  initialStep?: LarkSetupStep
}): React.JSX.Element {
  const { bot, open, onOpenChange, replaceApp, initialStep } = p
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  useConnectorSetupOpen('lark', open)
  const aside = useSetupStepAside()
  const hostName = useBotHostLabel(bot.hostId)
  const computerLabel =
    useBotComputerLabel(bot.hostId) ?? t('bots.host.thisComputer', 'this computer')
  const startStep: LarkSetupStep =
    initialStep ??
    (replaceApp
      ? { kind: 'manual', region: replaceApp.region, error: null }
      : INITIAL_LARK_SETUP_STEP)
  const [step, dispatch] = useReducer(reduceLarkSetupStep, startStep)
  const hostScansLark = useBotHostHas(bot.hostId, BOTS_LARK_ACCOUNT_SCAN_RUNTIME_CAPABILITY)
  const takesServerAddress = useBotHostHas(bot.hostId, BOTS_LARK_SERVER_ADDRESS_RUNTIME_CAPABILITY)
  const canScan = larkRegionSupportsQr(step.region, hostScansLark)
  const [busy, setBusy] = useState(false)
  const savedAddress = replaceApp?.serverAddress
  const [draft, setDraft] = useState<LarkManualDraft>({
    ...EMPTY_LARK_MANUAL_DRAFT,
    address: savedAddress ?? ''
  })
  const onDraft = (patch: Partial<LarkManualDraft>) =>
    setDraft((current) => ({ ...current, ...patch }))
  const typed = Boolean(
    draft.appId || draft.appSecret || draft.address.trim() !== (savedAddress ?? '')
  )
  const initExp = startStep.kind === 'qr' && startStep.session ? startStep.session.expiresAt : 0
  const [remainingMs, setRemainingMs] = useState(() => Math.max(0, initExp - Date.now()))
  const [poll, setPoll] = useState({ seq: 0, delayMs: 5_000, failures: 0 })
  const sessionIdRef = useRef<string | null>(null)
  const attemptRef = useRef(0)
  const approvalRef = useRef({ seq: 0, inFlight: false })
  const expiresAtRef = useRef(initExp)
  const [replaceAppId, setReplaceAppId] = useState(replaceApp?.appId)
  const calls = botLarkCalls(bot.hostId)
  const cancelActiveQr = useCallback(() => {
    attemptRef.current += 1
    approvalRef.current = { seq: approvalRef.current.seq + 1, inFlight: false }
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
    const attempt = attemptRef.current
    setPoll({ seq: 0, delayMs: 5_000, failures: 0 })
    expiresAtRef.current = 0
    setRemainingMs(0)
    dispatch({ type: 'qr_starting', region })
    const res = await calls.startQr({ botId: bot.id, region })
    if (attemptRef.current !== attempt) {
      if (res.ok) {
        void calls.cancelQr({ sessionId: res.value.sessionId })
      }
      return
    }
    if (!res.ok) {
      return dispatch({ type: 'qr_failed', error: larkHostSetupError(res) })
    }
    const [ttlMs, expAt] = qrExpiryWindow(res.value)
    sessionIdRef.current = res.value.sessionId
    expiresAtRef.current = expAt
    setRemainingMs(ttlMs)
    setPoll({ seq: 1, delayMs: res.value.intervalSec * 1_000, failures: 0 })
    dispatch({ type: 'qr_started', session: res.value })
  }

  const qrSessionId = step.kind === 'qr' ? (step.session?.sessionId ?? null) : null
  const qrActive =
    open && step.kind === 'qr' && step.session !== null && !step.expired && step.error === null
  const watch =
    step.kind === 'pending-admin' || step.kind === 'pending-enable' || step.kind === 'manual-finish'
      ? step
      : null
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
            // Else a scan of the last moment connects behind the offer of a new code.
            cancelActiveQr()
            dispatch({ type: 'qr_expired' })
          }
        } else if (watch?.kind === 'pending-admin' || watch?.kind === 'pending-enable') {
          await probeLarkApproval(bot.hostId, watch, guarded, false, approvalRef)
        } else if (watch) {
          await pollManualFinish(bot.hostId, watch, guarded)
        }
      }
    })
  }, [bot.hostId, cancelActiveQr, open, qrActive, watch])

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
      if (
        v.status === 'connected' ||
        v.status === 'pending_admin' ||
        v.status === 'pending_enable'
      ) {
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
    step.kind === 'connected' || step.kind === 'pending-admin'
      ? t('bots.lark.setup.isIn', '{{name}} is in {{service}}', sv)
      : step.kind === 'pending-enable'
        ? t('bots.lark.setup.pendingTitle', 'Waiting for admin approval')
        : step.kind === 'manual-finish'
          ? t('bots.lark.manualFinish.title', 'Finish in {{service}}', sv)
          : updatingCredentials
            ? t('bots.lark.setup.updateCredentialsTitle', 'Update {{service}} credentials', sv)
            : t('bots.lark.setup.connectBotTitle', 'Connect {{name}} to {{service}}', sv)
  const signedApp =
    step.kind === 'connected' || step.kind === 'pending-admin' || step.kind === 'pending-enable'
      ? step.app
      : null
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
    approvalRef.current = { seq: approvalRef.current.seq + 1, inFlight: false }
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
  const onManualConnect = async (appId: string, appSecret: string, serverAddress?: string) => {
    const replacing = replaceAppId
    const targetAppId = replacing ?? appId
    const duplicate = replacing ? null : findDuplicateLarkAppError(bot, targetAppId)
    if (duplicate) {
      return dispatch({ type: 'error', error: duplicate })
    }
    const res = await withBusy(setBusy, () =>
      calls.connectManual({
        botId: bot.id,
        region: replacing && replaceApp ? replaceApp.region : step.region,
        appId: targetAppId,
        appSecret,
        ...(serverAddress ? { serverAddress } : {}),
        ...(replacing ? { replaceAppId: replacing } : {})
      })
    )
    if (!res.ok) {
      return dispatch({
        type: 'error',
        error:
          res.error === LARK_SETUP_ERR.appAlreadyLinked
            ? larkAppAlreadyLinkedErrorForHost(bot.hostId)
            : larkHostSetupError(res)
      })
    }
    const v = res.value
    if (v.status === 'auth_error') {
      return dispatch({ type: 'error', error: v.error })
    }
    setReplaceAppId(undefined)
    void refreshBotHost(bot.hostId)
    void refreshBotLark(bot.hostId)
    if (replacing && v.status !== 'pairing_needed') {
      return dispatch({ type: v.status, app: v.app })
    }
    dispatch(manualConnectedEvent(v))
  }
  const checkAgain = (s: PendingApprovalStep) =>
    void withBusy(setBusy, () => probeLarkApproval(bot.hostId, s, dispatch, true, approvalRef))
  const common = { botName: bot.name, hostLabel: computerLabel, service, busy, onClose: close }
  const pickRegion = (region: LarkRegion) => {
    cancelActiveQr()
    dispatch({ type: 'pick_region', region })
  }
  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      aside={aside}
      connector={LARK}
      service={service}
      botName={bot.name}
      waiting={open && step.kind === 'qr' && !step.expired && step.error === null}
      pillAboveWorkspace
      contentClassName={isCompactStep ? 'sm:max-w-[456px]' : undefined}
      onInteractOutside={preventOutsideDismissWhenDirty(() => typed && step.kind === 'manual')}
      onOpenAutoFocus={(event) => {
        if (isCompactStep) {
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement) {
            event.currentTarget.focus()
          }
        }
      }}
    >
      <ConnectorSetupHeader
        connector={LARK}
        title={title}
        intro={
          !who && (step.kind === 'pending-admin' || step.kind === 'pending-enable')
            ? connectorSetupFor(bot, hostName)
            : ''
        }
        done={step.kind === 'connected' || step.kind === 'pending-admin'}
        line={
          step.kind === 'manual-finish' ? (
            step.app.serverAddress && step.app.wsState !== 'connected' ? (
              t(
                'bots.lark.manualFinish.socketWaitingLine',
                'Keys accepted · waiting for the live connection to {{address}}',
                { address: step.app.serverAddress }
              )
            ) : (
              t('bots.lark.manualFinish.connectedLine', 'Connected · persistent connection is live')
            )
          ) : step.kind === 'manual' && !updatingCredentials ? (
            <p className="text-sm text-muted-foreground">
              {step.region === 'feishu'
                ? t('bots.lark.region.feishu', 'Feishu (中国大陆)')
                : t('bots.lark.region.lark', 'Lark')}
              {' · '}
              <Button
                variant="link"
                size="inlineText"
                disabled={busy}
                onClick={() => pickRegion(step.region === 'feishu' ? 'lark' : 'feishu')}
              >
                {t('bots.lark.steps.otherRegion', 'Use {{other}} instead', {
                  other:
                    step.region === 'feishu'
                      ? t('bots.lark.service.lark', 'Lark')
                      : t('bots.lark.service.feishu', 'Feishu')
                })}
              </Button>
            </p>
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
          canScan={canScan}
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
          app={step.app}
          region={step.region}
          error={step.error}
          isLocal={bot.hostId === LOCAL_EXECUTION_HOST_ID}
          teammate={Boolean(bot.shareViewer)}
        />
      ) : step.kind === 'pending-admin' ? (
        <LarkPendingAdminStep {...common} step={step} onCheckAgain={() => checkAgain(step)} />
      ) : step.kind === 'pending-enable' ? (
        <LarkPendingEnableStep {...common} step={step} onCheckAgain={() => checkAgain(step)} />
      ) : step.kind === 'manual' && replaceAppId ? (
        <LarkUpdateCredentialsStep
          {...common}
          step={step}
          appId={replaceAppId}
          savedAddress={savedAddress}
          draft={draft}
          onDraft={onDraft}
          onConnect={(id, sec, address) => void onManualConnect(id, sec, address)}
          onClearError={() => dispatch({ type: 'clear_error' })}
        />
      ) : step.kind === 'manual' ? (
        <LarkManualSteps
          {...common}
          step={step}
          draft={draft}
          onDraft={onDraft}
          takesServerAddress={takesServerAddress}
          onConsoleInOrca={aside.stepAside}
          canScan={canScan}
          onConnect={(id, sec, address) => void onManualConnect(id, sec, address)}
          onClearError={() => dispatch({ type: 'clear_error' })}
          onUseQr={() => (canScan ? void startQr(step.region) : dispatch({ type: 'open_region' }))}
        />
      ) : (
        <LarkManualFinishStep {...common} step={step} />
      )}
    </ConnectorSetupDialog>
  )
}
