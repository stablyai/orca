// @protected-copy: says which account a bot is given.
import React, { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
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
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { botGitHubConnectCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotGitHub } from '@/lib/bots/connectors/bot-github-state'
import type { Bot } from '#shared/bot-types'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'
import { GITHUB_CODE_PAGE } from '#shared/bots/connectors/bot-github-connect'
import {
  BotGitHubConnectRun,
  type BotGitHubConnectView
} from '#shared/bots/connectors/bot-github-connect-run'

type ConnectBot = Pick<Bot, 'id' | 'hostId' | 'name'>

/** Connect an account…: a code for GitHub's page, then the question whether the bot uses who signed in. */
export function GitHubConnectAccountDialog({
  bot,
  open,
  onOpenChange
}: {
  bot: ConnectBot
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent scrollable className="sm:max-w-md">
        {open ? <ConnectSteps bot={bot} onClose={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function useConnectRun(
  { id, hostId }: ConnectBot,
  onConnected: () => void
): { view: BotGitHubConnectView; run: BotGitHubConnectRun | null } {
  const [view, setView] = useState<BotGitHubConnectView>({ kind: 'starting' })
  const [run, setRun] = useState<BotGitHubConnectRun | null>(null)
  const connected = React.useEffectEvent(onConnected)
  useEffect(() => {
    const next = new BotGitHubConnectRun(
      botGitHubConnectCalls(hostId, id),
      (shown) => {
        if (shown.kind === 'connected') {
          connected()
        } else {
          setView(shown)
        }
      },
      () => void refreshBotGitHub(hostId)
    )
    setRun(next)
    void next.start()
    return () => next.stop()
  }, [hostId, id])
  return { view, run }
}

function ConnectSteps({
  bot,
  onClose
}: {
  bot: ConnectBot
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { view, run } = useConnectRun(bot, onClose)
  const hostName = useBotComputerLabel(bot.hostId)
  const offline = hostName
    ? t('bots.slack.problem.offline', 'Orca can’t reach {{host}}.', { host: hostName })
    : t('bots.errors.generic', 'Something went wrong. Try again.')
  const again = (): void => void run?.start()
  const cancel = (
    <Button variant="ghost" size="sm" onClick={onClose}>
      {t('common.cancel', 'Cancel')}
    </Button>
  )
  if (view.kind === 'signed-in') {
    const { login } = view
    return (
      <>
        <DialogHeader className="text-left">
          <DialogTitle>
            {t('bots.github.connectAccount.useTitle', 'Signed in as @{{login}}', { login })}
          </DialogTitle>
          <DialogDescription>
            {t('bots.github.connectAccount.useNote', 'Use this account for {{bot}}?', {
              bot: bot.name
            })}
          </DialogDescription>
          {view.unsent ? (
            <p role="alert" className="text-sm text-destructive">
              {offline}
            </p>
          ) : null}
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" size="sm" disabled={view.using} onClick={again}>
            {t('bots.github.connectAccount.someoneElse', 'Sign in as someone else')}
          </Button>
          <Button size="sm" disabled={view.using} onClick={() => void run?.use(login)}>
            {t('bots.github.connectAccount.use', 'Use @{{login}}', { login })}
          </Button>
        </DialogFooter>
      </>
    )
  }
  return (
    <>
      <DialogHeader className="text-left">
        <DialogTitle>
          {t('bots.github.connectAccount.title', 'Connect a GitHub account')}
        </DialogTitle>
        {view.kind === 'ended' ? (
          <DialogDescription>
            <span role="alert" className="text-destructive">
              {view.reason === 'expired'
                ? t('bots.github.connectAccount.expired', 'The code expired.')
                : view.reason === 'denied'
                  ? t('bots.github.connectAccount.denied', 'The sign-in was cancelled on GitHub.')
                  : view.reason === 'notSaved'
                    ? t('bots.github.connectAccount.notSaved', 'Orca couldn’t save the account.')
                    : view.reason === 'offline'
                      ? offline
                      : view.reason === 'unclear'
                        ? t('bots.errors.generic', 'Something went wrong. Try again.')
                        : t('bots.github.connectAccount.failed', 'GitHub couldn’t be reached.')}
            </span>
          </DialogDescription>
        ) : (
          <DialogDescription>
            {t(
              'bots.github.connectAccount.note',
              'Sign in on GitHub as the account {{bot}} should use, then enter this code. Any browser works.',
              { bot: bot.name }
            )}
          </DialogDescription>
        )}
      </DialogHeader>
      {view.kind === 'code' ? (
        <ConnectCode userCode={view.userCode} />
      ) : view.kind === 'starting' ? (
        <p role="status" className="flex h-24 items-center justify-center">
          <LoadingSpinner />
          <span className="sr-only">
            {t('bots.github.connectAccount.starting', 'Getting a code…')}
          </span>
        </p>
      ) : null}
      <DialogFooter>
        {cancel}
        {view.kind === 'code' ? (
          <Button
            size="sm"
            onClick={() => openAppHttpLink(GITHUB_CODE_PAGE, { destination: 'system' })}
          >
            <ExternalLink />
            {t('bots.github.connectAccount.open', 'Open GitHub')}
          </Button>
        ) : view.kind === 'ended' ? (
          <Button size="sm" onClick={again}>
            {t('bots.github.connectAccount.newCode', 'Get a new code')}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  )
}

function ConnectCode({ userCode }: { userCode: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-border py-4">
      <span className="flex items-center gap-1.5">
        <span className="font-mono text-xl font-semibold tracking-widest select-text">
          {userCode}
        </span>
        <CopyTextButton
          text={userCode}
          label={t('bots.github.connectAccount.copyCode', 'Copy code')}
        />
      </span>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="select-text">{GITHUB_CODE_PAGE.replace(/^https:\/\//, '')}</span>
        <CopyTextButton
          text={GITHUB_CODE_PAGE}
          label={t('bots.github.connectAccount.copyLink', 'Copy link')}
        />
      </span>
      <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <LoadingSpinner className="size-3" />
        {t('bots.github.connectAccount.waiting', 'Waiting for GitHub…')}
      </span>
    </div>
  )
}
