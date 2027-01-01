// @protected-copy: drawn inside the security-surface setup dialog
import React, { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botWeComCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotWeCom } from '@/lib/bot-wecom-state'
import {
  BOT_WECOM_BOT_ID_IN_USE,
  BOT_WECOM_CONNECT_FAILED,
  BOT_WECOM_CREDENTIALS_REJECTED,
  BOT_WECOM_NOT_CONNECTED,
  BOT_WECOM_OFF,
  WECOM_DEFAULT_WS_URL
} from '#shared/connector-bot-wecom-contract'
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { ConnectorSetupHeader, connectorSetupFor } from '../connectors/connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connectors/connector-setup-surface'
import { useBotComputerLabel, useBotHostLabel } from '../hosts/use-bot-host-label'
import { WeComIcon } from './WeComIcon'
import {
  WeComClaimStepBody,
  WeComCredentialsFooter,
  WeComCredentialsIntroSteps,
  WeComDoneStepBody,
  WeComSecretField
} from './BotWeComSetupSections'

const WECOM = { id: 'wecom', Icon: WeComIcon } as const
const CLAIM_TIMEOUT_MS = 10 * 60_000
const CLAIM_POLL_MS = 3_000

export type WeComSetupStep =
  | { kind: 'credentials' }
  | { kind: 'claim'; botWid: string; code: string; startedAt: number }
  | { kind: 'done' }

type WeComSetupActions = {
  setStep: React.Dispatch<React.SetStateAction<WeComSetupStep>>
  setError: (error: string | null) => void
  setTimedOut: (timedOut: boolean) => void
  setBusy: (busy: boolean) => void
}

export function wecomConnectErrorText(error: string, t: Translate): string {
  switch (error) {
    case BOT_WECOM_CREDENTIALS_REJECTED:
      return t(
        'bots.wecom.error.credentialsRejected',
        'WeCom rejected the BotID or Secret. Check both in the admin console and try again.'
      )
    case BOT_WECOM_BOT_ID_IN_USE:
      return t(
        'bots.wecom.error.botIdInUse',
        'This BotID is already connected to another Orca bot. Disconnect it there or use a different BotID.'
      )
    case BOT_WECOM_NOT_CONNECTED:
      return t(
        'bots.wecom.error.notConnected',
        'The previous WeCom connection was not found. Connect again without replacing it.'
      )
    case BOT_WECOM_OFF:
      return t(
        'bots.wecom.error.off',
        'The WeCom connector is turned off on this host. Enable it in connector settings first.'
      )
    case BOT_WECOM_CONNECT_FAILED:
      return t(
        'bots.wecom.error.connectFailed',
        'Could not establish a WeCom connection. Check the network and WebSocket address.'
      )
    default:
      return error || t('bots.wecom.error.generic', 'Could not connect to WeCom. Try again.')
  }
}

// Module-level so React Compiler does not lower a try/finally inside the component.
async function runWeComConnect(params: {
  hostId: ExecutionHostId
  botId: string
  botWid: string
  secret: string
  wsUrl: string
  replaceBotWid?: string
  attempt: number
  attemptRef: { current: number }
  t: Translate
  actions: WeComSetupActions
}): Promise<void> {
  const { hostId, botId, botWid, secret, wsUrl, replaceBotWid, attempt, attemptRef, t, actions } =
    params
  try {
    const res = await botWeComCalls(hostId).connect({
      botId,
      botWid,
      secret,
      ...(wsUrl ? { wsUrl } : {}),
      ...(replaceBotWid ? { replaceBotWid } : {})
    })
    if (attemptRef.current !== attempt) {
      return
    }
    if (!res.ok) {
      actions.setError(wecomConnectErrorText(res.error, t))
      return
    }
    const result = res.value
    if (result.status === 'auth_error') {
      actions.setError(wecomConnectErrorText(result.error, t))
    } else if (result.status === 'pending_claim') {
      void refreshBotHost(hostId)
      void refreshBotWeCom(hostId)
      actions.setStep({ kind: 'claim', botWid, code: result.code, startedAt: Date.now() })
    } else {
      void refreshBotHost(hostId)
      void refreshBotWeCom(hostId)
      actions.setStep({ kind: 'done' })
    }
  } catch {
    if (attemptRef.current === attempt) {
      actions.setError(t('bots.wecom.error.generic', 'Could not connect to WeCom. Try again.'))
    }
  } finally {
    if (attemptRef.current === attempt) {
      actions.setBusy(false)
    }
  }
}

function useWeComClaimPolling(params: {
  hostId: ExecutionHostId
  open: boolean
  step: WeComSetupStep
  timedOut: boolean
  attemptRef: { current: number }
  setStep: React.Dispatch<React.SetStateAction<WeComSetupStep>>
  setTimedOut: (timedOut: boolean) => void
}): void {
  const { hostId, open, step, timedOut, attemptRef, setStep, setTimedOut } = params
  const claimBotWid = step.kind === 'claim' ? step.botWid : null
  const claimCode = step.kind === 'claim' ? step.code : null
  const claimStartedAt = step.kind === 'claim' ? step.startedAt : 0
  const active = open && claimBotWid !== null && !timedOut

  useEffect(() => {
    if (!active || claimBotWid === null || claimCode === null) {
      return undefined
    }
    const attempt = attemptRef.current
    let alive = true
    const deadline = claimStartedAt + CLAIM_TIMEOUT_MS
    const dispose = installWindowVisibilityInterval({
      intervalMs: CLAIM_POLL_MS,
      run: () => {
        if (Date.now() >= deadline) {
          if (alive) {
            setTimedOut(true)
          }
          return
        }
        void botWeComCalls(hostId)
          .claimState({ botWid: claimBotWid })
          .then((res) => {
            if (!alive || attemptRef.current !== attempt) {
              return
            }
            if (res.ok && res.value.status === 'claimed') {
              void refreshBotHost(hostId)
              void refreshBotWeCom(hostId)
              setStep({ kind: 'done' })
              return
            }
            if (res.ok && res.value.status === 'pending' && res.value.code !== claimCode) {
              const nextCode = res.value.code
              setStep((prev) =>
                prev.kind === 'claim' && prev.code !== nextCode
                  ? { ...prev, code: nextCode, startedAt: Date.now() }
                  : prev
              )
            }
          })
          .catch(() => {})
      }
    })
    return () => {
      alive = false
      dispose()
    }
  }, [active, attemptRef, claimBotWid, claimCode, claimStartedAt, hostId, setStep, setTimedOut])
}

function BotWeComSetupSession(p: {
  bot: Bot
  open: boolean
  onClose: () => void
  replaceBotWid?: string
  initialBotWid?: string
  initialStep?: WeComSetupStep
  onWaitingChange: (waiting: boolean) => void
}): React.JSX.Element {
  const { bot, open, onClose, replaceBotWid, initialBotWid, initialStep, onWaitingChange } = p
  const t = useTranslate()
  const hostName = useBotHostLabel(bot.hostId)
  const hostLabel = useBotComputerLabel(bot.hostId) ?? t('bots.host.thisComputer', 'this computer')
  const service = t('bots.wecom.serviceName', 'WeCom')

  const [step, setStep] = useState<WeComSetupStep>(initialStep ?? { kind: 'credentials' })
  const [botWid, setBotWid] = useState(initialBotWid ?? replaceBotWid ?? '')
  const [secret, setSecret] = useState('')
  const [wsUrl, setWsUrl] = useState('')
  const [showSecret, setShowSecret] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [timedOut, setTimedOut] = useState(false)
  const attemptRef = useRef(0)

  const finishConnected = () => {
    void refreshBotHost(bot.hostId)
    void refreshBotWeCom(bot.hostId)
    onClose()
  }

  useWeComClaimPolling({
    hostId: bot.hostId,
    open,
    step,
    timedOut,
    attemptRef,
    setStep,
    setTimedOut
  })
  useEffect(() => {
    onWaitingChange(step.kind === 'claim' && !timedOut)
    return () => onWaitingChange(false)
  }, [onWaitingChange, step.kind, timedOut])

  const connect = async (): Promise<void> => {
    setAttempted(true)
    const id = botWid.trim()
    const sec = secret.trim()
    if (!id || !sec || busy) {
      return
    }
    const attempt = ++attemptRef.current
    setError(null)
    setTimedOut(false)
    setBusy(true)
    await runWeComConnect({
      hostId: bot.hostId,
      botId: bot.id,
      botWid: id,
      secret: sec,
      wsUrl: wsUrl.trim(),
      ...(replaceBotWid ? { replaceBotWid } : {}),
      attempt,
      attemptRef,
      t,
      actions: { setStep, setError, setTimedOut, setBusy }
    })
  }

  const title =
    step.kind === 'claim'
      ? t('bots.wecom.setup.claimTitle', 'Finish in {{service}}', { service })
      : step.kind === 'done'
        ? t('bots.wecom.setup.doneTitle', '{{name}} is in {{service}}', { name: bot.name, service })
        : replaceBotWid
          ? t('bots.wecom.setup.updateTitle', 'Update {{service}} credentials', { service })
          : t('bots.wecom.setup.connectTitle', 'Connect {{service}} Smart Bot', { service })

  return (
    <>
      <ConnectorSetupHeader
        connector={WECOM}
        title={title}
        intro={
          step.kind === 'credentials'
            ? connectorSetupFor(bot, hostName)
            : step.kind === 'claim'
              ? t(
                  'bots.wecom.setup.claimIntro',
                  'The long connection is live. Claim ownership in {{service}} to start using it.',
                  { service }
                )
              : t('bots.wecom.setup.doneLine', 'Connected · long connection is live')
        }
        done={step.kind === 'done'}
      />

      {step.kind === 'credentials' ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            void connect()
          }}
        >
          <WeComCredentialsIntroSteps botName={bot.name} />

          <div className="space-y-1">
            <Label htmlFor="wecom-bot-id">{t('bots.wecom.setup.botIdLabel', 'BotID')}</Label>
            <Input
              id="wecom-bot-id"
              value={botWid}
              onChange={(e) => {
                setBotWid(e.target.value)
                if (error) {
                  setError(null)
                }
              }}
              placeholder={t('bots.wecom.setup.botIdPlaceholder', 'Paste WeCom BotID')}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={attempted && !botWid.trim() ? true : undefined}
              disabled={busy}
            />
          </div>

          <WeComSecretField
            secret={secret}
            showSecret={showSecret}
            busy={busy}
            invalid={Boolean(attempted && !secret.trim())}
            onSecretChange={(value) => {
              setSecret(value)
              if (error) {
                setError(null)
              }
            }}
            onToggleShowSecret={() => setShowSecret((v) => !v)}
          />

          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <ChevronDown
                  className={`size-3.5 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
                />
                {t('bots.wecom.setup.advanced', 'Advanced settings')}
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-2 space-y-1">
                <Label htmlFor="wecom-ws-url" variant="settings">
                  {t('bots.wecom.setup.wsUrlLabel', 'WebSocket URL (optional)')}
                </Label>
                <Input
                  id="wecom-ws-url"
                  value={wsUrl}
                  onChange={(e) => setWsUrl(e.target.value)}
                  placeholder={WECOM_DEFAULT_WS_URL}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                />
              </div>
            </CollapsibleContent>
          </Collapsible>

          {attempted && (!botWid.trim() || !secret.trim()) ? (
            <p role="alert" className="text-xs text-destructive">
              {t('bots.wecom.setup.requiredError', 'Enter both BotID and Secret.')}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <p className="text-xs leading-relaxed text-muted-foreground">
            {t(
              'bots.wecom.setup.storageNote',
              'Stored on {{host}}. Never sent to Orca Cloud. Only people you allow can talk to {{name}}.',
              { host: hostLabel, name: bot.name }
            )}
          </p>

          <WeComCredentialsFooter busy={busy} replaceBotWid={replaceBotWid} onClose={onClose} />
        </form>
      ) : step.kind === 'claim' ? (
        <WeComClaimStepBody
          code={step.code}
          timedOut={timedOut}
          busy={busy}
          onBack={() => setStep({ kind: 'credentials' })}
          onClose={onClose}
        />
      ) : (
        <WeComDoneStepBody botName={bot.name} onDone={finishConnected} />
      )}
    </>
  )
}

export function BotWeComSetupDialog(p: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
  replaceBotWid?: string
  initialBotWid?: string
  initialStep?: WeComSetupStep
}): React.JSX.Element {
  const { bot, open, onOpenChange, replaceBotWid, initialBotWid, initialStep } = p
  const t = useTranslate()
  const aside = useSetupStepAside()
  const service = t('bots.wecom.serviceName', 'WeCom')
  const [waiting, setWaiting] = useState(false)
  const close = () => onOpenChange(false)

  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      aside={aside}
      connector={WECOM}
      service={service}
      botName={bot.name}
      waiting={waiting}
      contentClassName="sm:max-w-[480px]"
    >
      <BotWeComSetupSession
        bot={bot}
        open={open}
        onClose={close}
        replaceBotWid={replaceBotWid}
        initialBotWid={initialBotWid}
        initialStep={initialStep}
        onWaitingChange={setWaiting}
      />
    </ConnectorSetupDialog>
  )
}
