// @protected-copy: drawn inside the security-surface setup dialog
import React, { useReducer, useState } from 'react'
import { ChevronLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LarkIcon } from '@/components/icons/LarkIcon'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { useBotHostHas } from '@/lib/bot-host-status'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import {
  BOTS_LARK_ACCOUNT_SCAN_RUNTIME_CAPABILITY,
  BOTS_LARK_SERVER_ADDRESS_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import type { Bot, BotLarkApp } from '#shared/bot-types'
import { larkAppKey, type LarkRegion } from '#shared/connector-bot-lark-contract'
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
  manualConnectedEvent
} from './BotLarkManualFinishStep'
import {
  EMPTY_LARK_MANUAL_DRAFT,
  LarkManualSteps,
  type LarkManualDraft
} from './BotLarkManualSteps'
import { LarkFinishLine } from './LarkSetupHeaderLines'
import { LarkUpdateCredentialsStep } from './BotLarkUpdateCredentialsStep'
import {
  LarkPendingAdminStep,
  LarkPendingEnableStep,
  LarkRegionAndQrSteps
} from './BotLarkSetupSteps'
import { probeLarkApproval, type PendingApprovalStep } from './lark-approval-probe'
import { findDuplicateLarkAppError, larkAppAlreadyLinkedErrorForHost } from './lark-duplicate-app'
import { larkSetupTitle, larkSignedInAs } from './lark-setup-heading'
import {
  INITIAL_LARK_SETUP_STEP,
  LARK_SETUP_ERR,
  larkHostSetupError,
  larkRegionSupportsQr,
  reduceLarkSetupStep,
  type LarkSetupStep
} from './lark-setup-step'
import { useLarkApprovalWatch } from './use-lark-approval-watch'
import { useLarkQrSession } from './use-lark-qr-session'

const LARK = { id: 'lark', Icon: LarkIcon } as const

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
  replaceApp?: Pick<BotLarkApp, 'appId' | 'region'>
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
  const [draft, setDraft] = useState(EMPTY_LARK_MANUAL_DRAFT)
  const onDraft = (patch: Partial<LarkManualDraft>) =>
    setDraft((current) => ({ ...current, ...patch }))
  const typed = [draft.appId, draft.appSecret, draft.address].some(Boolean)
  const [replaceAppId, setReplaceAppId] = useState(replaceApp?.appId)
  const calls = botLarkCalls(bot.hostId)
  const { remainingMs, attemptRef, approvalRef, dropAnswers, cancelQr, resetQr, startQr } =
    useLarkQrSession({ bot, calls, open, startStep, step, dispatch, setDraft })
  useLarkApprovalWatch(bot.hostId, open, step, dispatch, attemptRef, approvalRef)

  const close = () => {
    resetQr()
    dispatch({ type: 'reset' })
    onOpenChange(false)
  }

  const service =
    step.region === 'feishu'
      ? t('bots.lark.service.feishu', 'Feishu')
      : t('bots.lark.service.lark', 'Lark')
  const sv = { name: bot.name, service }
  const isCompactStep = step.kind === 'region' || step.kind === 'qr'
  const updatingCredentials = step.kind === 'manual' && Boolean(replaceAppId)
  const title = larkSetupTitle(t, step.kind, sv, updatingCredentials)
  const signedApp =
    step.kind === 'connected' || step.kind === 'pending-admin' || step.kind === 'pending-enable'
      ? step.app
      : null
  const who = larkSignedInAs(t, signedApp)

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
    dropAnswers()
    const res = await withBusy(setBusy, () =>
      calls.disconnect({ botId: bot.id, appId: signedApp.appId })
    )
    if (!res.ok) {
      return dispatch({ type: 'error', error: LARK_SETUP_ERR.generic })
    }
    void refreshBotLark(bot.hostId)
    setReplaceAppId(undefined)
    setDraft(EMPTY_LARK_MANUAL_DRAFT)
    dispatch({ type: 'not_you' })
  }
  const onManualConnect = async (appId: string, appSecret: string, serverAddress?: string) => {
    const replacing = replaceAppId
    const targetAppId = replacing ?? larkAppKey(appId, serverAddress)
    const duplicate = replacing ? null : findDuplicateLarkAppError(bot, targetAppId)
    if (duplicate) {
      return dispatch({ type: 'error', error: duplicate })
    }
    const res = await withBusy(setBusy, () =>
      calls.connectManual({
        botId: bot.id,
        region: replacing && replaceApp ? replaceApp.region : step.region,
        appId: replacing ?? appId,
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
    setDraft(EMPTY_LARK_MANUAL_DRAFT)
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
  const pickRegion = (region: LarkRegion) =>
    larkRegionSupportsQr(region, hostScansLark)
      ? void startQr(region)
      : dispatch({ type: 'open_manual', region })
  const canGoBack = !replaceAppId && ['qr', 'manual'].includes(step.kind)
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
      {canGoBack ? (
        <Button
          variant="ghost"
          size="xs"
          className="-mt-2 -ml-2 justify-self-start"
          disabled={busy}
          onClick={() => {
            cancelQr()
            dispatch({ type: 'open_region' })
          }}
        >
          <ChevronLeft className="size-3.5" />
          {t('bots.apps.back', 'Back')}
        </Button>
      ) : null}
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
            <LarkFinishLine app={step.app} />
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
            cancelQr()
            dispatch({ type: 'open_manual', region: step.region })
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
          secret={draft.appSecret}
          onSecret={(appSecret) => {
            onDraft({ appSecret })
            dispatch({ type: 'clear_error' })
          }}
          onConnect={(id, sec) => void onManualConnect(id, sec)}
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
          onUseQr={() => void startQr(step.region)}
        />
      ) : (
        <LarkManualFinishStep {...common} step={step} />
      )}
    </ConnectorSetupDialog>
  )
}
