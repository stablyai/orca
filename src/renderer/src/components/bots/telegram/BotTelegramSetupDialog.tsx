// @protected-copy: drawn inside the security-surface setup dialog
import React, { useMemo, useReducer, useState } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { botTelegramCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotTelegram } from '@/lib/bot-telegram-state'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import type { Bot } from '#shared/bot-types'
import { BOT_TELEGRAM_CONNECT_FAILED } from '#shared/connector-bot-telegram-contract'
import { ConnectorSetupDialog, useSetupStepAside } from '../connectors/connector-setup-surface'
import {
  TELEGRAM_BRAND,
  TelegramClaimStep,
  TelegramConnectedStep,
  TelegramQrStep,
  TelegramTokenStep,
  TelegramWebhookStep
} from './BotTelegramSetupSteps'
import {
  INITIAL_TELEGRAM_SETUP_STEP,
  reduceTelegramSetupStep,
  telegramTokenConnectLeftover,
  type TelegramSetupStep
} from './telegram-setup-step'
import { useTelegramClaimPoll } from './use-telegram-claim-poll'
import { useTelegramPairing } from './use-telegram-pairing'

async function runWithBusy(
  setBusy: (busy: boolean) => void,
  work: () => Promise<void>
): Promise<void> {
  setBusy(true)
  try {
    await work()
  } finally {
    setBusy(false)
  }
}

export function BotTelegramSetupDialog({
  bot,
  open,
  onOpenChange,
  replaceTelegramBotId,
  initialStep = INITIAL_TELEGRAM_SETUP_STEP
}: {
  bot: Bot
  /** Reconnect: the link the new bot replaces once it pairs. */
  replaceTelegramBotId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  initialStep?: TelegramSetupStep
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const aside = useSetupStepAside()
  const [step, dispatch] = useReducer(reduceTelegramSetupStep, initialStep)
  const [busy, setBusy] = useState(false)
  const [unsaved, setUnsaved] = useState(false)
  const calls = useMemo(() => botTelegramCalls(bot.hostId), [bot.hostId])
  const service = t('bots.telegram.serviceName', 'Telegram')

  const { countdown, startSeqRef, replaceRef, cancelActive, startNewPairing, finishPairing } =
    useTelegramPairing({ bot, calls, open, initialStep, replaceTelegramBotId, step, dispatch })
  useTelegramClaimPoll(
    bot.hostId,
    calls,
    open && step.kind === 'claim' ? step.bot.telegramBotId : null,
    dispatch
  )

  const handleRetryConnect = (): void => {
    // The host drops the pairing on a rejected token, so only other errors retry the same one.
    const sameAgain = step.error && step.error !== 'unauthorized' && step.error !== 'invalid_token'
    if (step.kind === 'qr' && step.pairing && !step.expired && sameAgain) {
      dispatch({ type: 'clear_error' })
      return
    }
    void startNewPairing()
  }

  const handleClearWebhook = (): void => {
    if (step.kind !== 'webhook_conflict') {
      return
    }
    const { pairingId } = step
    void runWithBusy(setBusy, async () => {
      const res = await calls.clearWebhookAndConnect({ pairingId })
      if (!res.ok) {
        dispatch({ type: 'error', error: res.error })
      } else if (res.value.status === 'connected') {
        finishPairing(res.value.bot)
      } else if (res.value.status === 'auth_error') {
        dispatch({ type: 'error', error: res.value.error })
      }
    })
  }

  // The one-tap pairing is dropped: only one way connects at a time.
  const handleUseToken = (): void => {
    cancelActive()
    dispatch({ type: 'show_token' })
  }

  const handleConnectToken = (token: string): void => {
    const seq = startSeqRef.current
    dispatch({ type: 'clear_error' })
    void runWithBusy(setBusy, async () => {
      const res = await calls
        .connectToken({
          botId: bot.id,
          token,
          ...(replaceRef.current ? { replaceTelegramBotId: replaceRef.current } : {})
        })
        .catch(() => ({ ok: false as const, error: BOT_TELEGRAM_CONNECT_FAILED }))
      if (seq !== startSeqRef.current) {
        // Closed while checking: nobody is left to send the pair code, so take the silent bot back.
        const leftover = telegramTokenConnectLeftover(res)
        if (leftover) {
          void calls
            .disconnect({ botId: bot.id, telegramBotId: leftover })
            .then(() => refreshBotTelegram(bot.hostId))
        }
        return
      }
      if (!res.ok) {
        dispatch({ type: 'error', error: res.error })
        return
      }
      void refreshBotTelegram(bot.hostId)
      replaceRef.current = undefined
      dispatch(
        res.value.status === 'claimed'
          ? { type: 'connected', bot: res.value.bot }
          : { type: 'claim', bot: res.value.bot, code: res.value.code }
      )
    })
  }

  const handleNotYou = (): void => {
    if (step.kind !== 'connected' || busy) {
      return
    }
    const { telegramBotId } = step.bot
    void runWithBusy(setBusy, async () => {
      const confirmed = await confirm({
        title: t('bots.telegram.setup.notYouTitle', 'Disconnect and switch Telegram account?'),
        description: t(
          'bots.telegram.setup.notYouBody',
          'This disconnects the current Telegram bot and starts a new link for {{name}}.',
          { name: bot.name }
        ),
        confirmLabel: t('bots.telegram.setup.notYouConfirm', 'Switch account'),
        confirmVariant: 'destructive'
      })
      if (!confirmed) {
        return
      }
      const gone = await calls.disconnect({ botId: bot.id, telegramBotId })
      void refreshBotTelegram(bot.hostId)
      if (gone.ok) {
        await startNewPairing()
      }
    })
  }

  const handleClose = (): void => {
    cancelActive()
    onOpenChange(false)
  }

  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          cancelActive()
        }
        onOpenChange(next)
      }}
      aside={aside}
      connector={TELEGRAM_BRAND}
      service={service}
      botName={bot.name}
      waiting={step.kind === 'qr' && !step.expired && !step.error}
      contentClassName="sm:max-w-[456px]"
      onInteractOutside={preventOutsideDismissWhenDirty(() => unsaved)}
      // Focus lands on the dialog, not a button, so opening does not show a stray focus ring.
      onOpenAutoFocus={(event) => {
        if (step.kind === 'token' || step.kind === 'connected') {
          return
        }
        event.preventDefault()
        if (event.currentTarget instanceof HTMLElement) {
          event.currentTarget.focus()
        }
      }}
    >
      {step.kind === 'qr' ? (
        <TelegramQrStep
          botName={bot.name}
          pairing={step.pairing}
          expired={step.expired}
          error={step.error}
          countdown={countdown}
          onRetry={handleRetryConnect}
          onUseToken={handleUseToken}
          onClose={handleClose}
        />
      ) : step.kind === 'token' ? (
        <TelegramTokenStep
          botName={bot.name}
          error={step.error}
          busy={busy}
          onEdit={() => dispatch({ type: 'clear_error' })}
          onSubmit={handleConnectToken}
          onUnsavedChange={setUnsaved}
          onBack={() => void startNewPairing()}
        />
      ) : step.kind === 'claim' ? (
        <TelegramClaimStep
          botName={bot.name}
          botUsername={step.bot.botUsername}
          code={step.code}
          onClose={handleClose}
        />
      ) : step.kind === 'webhook_conflict' ? (
        <TelegramWebhookStep
          botName={bot.name}
          webhookUrl={step.webhookUrl}
          error={step.error}
          busy={busy}
          onConfirm={handleClearWebhook}
          onClose={handleClose}
        />
      ) : (
        <TelegramConnectedStep
          botName={bot.name}
          status={step.bot}
          busy={busy}
          onNotYou={handleNotYou}
          onClose={handleClose}
        />
      )}
    </ConnectorSetupDialog>
  )
}
