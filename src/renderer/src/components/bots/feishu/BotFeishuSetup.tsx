// @protected-copy scope=file
import React, { useCallback, useState } from 'react'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import {
  FEISHU_APP_ALREADY_CONNECTED,
  type FeishuLocalState
} from '../../../../../shared/bots/feishu-local'
import { BotFeishuConnectScreen } from './BotFeishuConnectScreen'
import { BotFeishuDetailsScreen } from './BotFeishuDetailsScreen'
import { useFeishuState } from './feishu-local-client'

function FeishuSetupStatus({
  state
}: {
  state: FeishuLocalState | null | undefined
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-sm text-muted-foreground" role="status">
      {state === null
        ? t('bots.feishu.hostError', 'Could not read the bot’s host.')
        : t('bots.feishu.loading', 'Checking the host…')}
    </p>
  )
}

export function BotFeishuSetup({
  bot,
  onClose
}: {
  bot: Bot
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const state = useFeishuState(bot)
  const [error, setError] = useState<string | null>(null)
  const clearError = useCallback(() => setError(null), [])
  const off = state?.status === 'off'

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent surface="security" aria-describedby={undefined} scrollable>
        <div className="flex items-center gap-2">
          <BotAppBrandLogo app={{ id: 'feishu-local' }} />
          <DialogTitle>
            {off
              ? t('bots.feishu.setupTitle', 'Configure Feishu messages')
              : t('bots.feishu.title', 'Feishu on this host')}
          </DialogTitle>
        </div>
        {state === undefined || state === null ? (
          <FeishuSetupStatus state={state} />
        ) : off ? (
          <BotFeishuConnectScreen
            bot={bot}
            state={state}
            onError={(message) => setError(message ?? '')}
            onSuccess={clearError}
          />
        ) : (
          <BotFeishuDetailsScreen
            bot={bot}
            state={state}
            onError={() => setError('')}
            onSuccess={clearError}
          />
        )}
        {error !== null ? (
          <p role="alert" className="text-xs text-destructive">
            {error === FEISHU_APP_ALREADY_CONNECTED
              ? t(
                  'bots.feishu.errorAlreadyConnected',
                  'This app is already connected to another bot on this host. Its Feishu developer configuration may already have been updated; disconnect the other connection first.'
                )
              : t(
                  'bots.feishu.error',
                  'Check the connection method and access rules, then confirm this app is available for this bot.'
                )}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
