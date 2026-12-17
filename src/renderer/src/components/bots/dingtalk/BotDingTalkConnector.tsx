import React, { useEffect, useState } from 'react'
import { callBotRpc, useStableBotRef } from '@/lib/bot-hosts'
import { useTranslate } from '@/i18n/use-translate'
import { toast } from 'sonner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import type { Bot } from '../../../../../shared/bot-types'
import type { DingTalkCliStatus } from '../../../../../shared/bots/bot-dingtalk'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import { BotConnectorRowFrame } from '../BotConnectorRow'
import { BotHowToAsk } from '../BotHowToAsk'
import { connectorDescription } from '../bot-connector-descriptions'
import { DINGTALK_CONNECTOR } from '../bot-connectors'

const INSTALL_GUIDE = 'https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli#installation'
const LOGIN_COMMAND = 'dws auth login'

function useDingTalkStatus(bot: Bot) {
  const target = useStableBotRef(bot)
  const [attempt, setAttempt] = useState(0)
  const [check, setCheck] = useState<{ attempt: number; status: DingTalkCliStatus } | null>(null)
  useEffect(() => {
    let current = true
    void callBotRpc<DingTalkCliStatus>(target, 'bots.dingtalk.status', { botId: target.id }).then(
      (status) => current && setCheck({ attempt, status }),
      () => current && setCheck({ attempt, status: 'failed' })
    )
    return () => {
      current = false
    }
  }, [attempt, target])
  return {
    status: check?.attempt === attempt ? check.status : null,
    refresh: () => setAttempt((value) => value + 1)
  }
}

function DingTalkDetails({
  status,
  refresh
}: ReturnType<typeof useDingTalkStatus>): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
      {status === 'missing' ? (
        <Button asChild variant="link" size="inlineInherit">
          <a href={INSTALL_GUIDE} target="_blank" rel="noreferrer">
            {t('bots.dingtalk.install', 'Open the official DingTalk CLI installation guide')}
          </a>
        </Button>
      ) : null}
      {status === 'signed-out' || status === 'missing' ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {t('bots.dingtalk.runOnComputer', 'Run on this computer')}
          <code>{LOGIN_COMMAND}</code>
          <CopyTextButton
            text={LOGIN_COMMAND}
            label={t('bots.dingtalk.copyLogin', 'Copy sign-in command')}
          />
        </div>
      ) : null}
      {status === 'failed' ? (
        <p>
          {t(
            'bots.dingtalk.checkFailedNote',
            'Check that dws is up to date and runs in your terminal, then try again.'
          )}
        </p>
      ) : null}
      <Button variant="outline" size="sm" onClick={refresh} disabled={status === null}>
        {t('bots.dingtalk.checkAgain', 'Check again')}
      </Button>
    </div>
  )
}

function useDingTalkStatusLabel(status: DingTalkCliStatus | null): string {
  const t = useTranslate()
  switch (status) {
    case 'ready':
      return t('bots.dingtalk.signedIn', 'Signed in on this computer')
    case 'signed-out':
      return t('bots.dingtalk.signInNeeded', 'Sign-in needed')
    case 'missing':
      return t('bots.dingtalk.missing', 'CLI not found')
    case 'failed':
      return t('bots.dingtalk.checkFailed', 'Couldn’t check the CLI')
    case null:
      return t('bots.dingtalk.checking', 'Checking the CLI…')
  }
}

async function addDingTalkAccess(bot: Bot): Promise<boolean> {
  try {
    await callBotRpc(bot, 'bots.dingtalk.setAccess', { botId: bot.id, enabled: true })
    return true
  } catch {
    return false
  }
}

export function BotDingTalkSetupDialog({
  bot,
  onOpenChange
}: {
  bot: Bot
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const check = useDingTalkStatus(bot)
  const label = useDingTalkStatusLabel(check.status)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const connect = async (): Promise<void> => {
    setBusy(true)
    setFailed(false)
    const connected = await addDingTalkAccess(bot)
    if (connected) {
      onOpenChange(false)
    } else {
      setFailed(true)
      check.refresh()
    }
    setBusy(false)
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent surface="security" className="sm:max-w-md" busy={busy}>
        <DialogHeader>
          <BotAppBrandLogo app={DINGTALK_CONNECTOR} />
          <DialogTitle>{DINGTALK_CONNECTOR.label}</DialogTitle>
          <DialogDescription>
            {t(
              'bots.dingtalk.access',
              'Let this bot list the DingTalk calendars available to the account signed in to dws on this computer, when you ask in Orca.'
            )}
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm" role="status">
          {label}
        </p>
        <DingTalkDetails {...check} />
        {failed ? (
          <p role="alert" className="text-sm text-destructive">
            {t(
              'bots.dingtalk.connectFailed',
              'Couldn’t add DingTalk CLI. Try again after checking its sign-in.'
            )}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => void connect()} disabled={check.status !== 'ready' || busy}>
            {t('bots.apps.add', 'Add')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function BotDingTalkConnector({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const check = useDingTalkStatus(bot)
  const label = useDingTalkStatusLabel(check.status)
  const connected = check.status === 'ready'
  return (
    <BotConnectorRowFrame
      icon={null}
      logo={<BotAppBrandLogo app={DINGTALK_CONNECTOR} />}
      name={DINGTALK_CONNECTOR.label}
      description={connectorDescription('dingtalk')}
      status={check.status ? { label, tone: connected ? 'connected' : 'attention' } : null}
      checking={check.status === null}
      actions={{
        remove: {
          label: t('bots.dingtalk.remove', 'Disconnect DingTalk CLI'),
          onSelect: () =>
            void callBotRpc(bot, 'bots.dingtalk.setAccess', {
              botId: bot.id,
              enabled: false
            }).catch(() =>
              toast.error(t('bots.dingtalk.removeFailed', 'Couldn’t disconnect DingTalk CLI.'))
            )
        }
      }}
    >
      <div className="flex flex-col items-start gap-2 px-2 py-3">
        {connected ? (
          <BotHowToAsk
            text={t(
              'bots.dingtalk.howToAsk',
              'In Orca desktop, ask: <code>Which DingTalk calendars can I see?</code>'
            )}
          />
        ) : null}
        <DingTalkDetails {...check} />
      </div>
    </BotConnectorRowFrame>
  )
}
