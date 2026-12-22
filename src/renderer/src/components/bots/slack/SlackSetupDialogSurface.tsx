// @protected-copy: drawn inside the security-surface setup dialog
import { useEffect, useState, type ComponentType, type ComponentProps } from 'react'
import { SlackIcon } from '@/components/icons/SlackIcon'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { focusOpenedBrowserLink } from '@/lib/browser/navigation/browser-link-focus'
import type { BrowserOpenResult } from '@/lib/browser/navigation/browser-link-destination'
import { botSlackApps, type Bot } from '../../../../../shared/bot-types'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { OrcaCloudSignInGate, orcaCloudSignInReason } from '../orca-cloud-sign-in'
import type { SlackBrowserHandoff, SlackConfigTokenForm } from './SlackConfigTokenForm'
import { forgetOpenedSlackPages } from './slack-opened-pages'

const SLACK = { id: 'slack', Icon: SlackIcon } as const

export type SlackSetupDialogProps = {
  bot: Bot
  /** A workspace the bot is already in; none adds it to Slack, or to another workspace. */
  teamId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onLocalBrowserOpen?: SlackBrowserHandoff
}

export type SlackSetupFlowProps = {
  bot: Bot
  teamId: string | undefined
  title: string
  onClose: () => void
  aside: ReturnType<typeof useSetupStepAside>
  tokenBrowser: NonNullable<ComponentProps<typeof SlackConfigTokenForm>['browser']>
  forgetTokenDraft: () => void
}

/** "Add connector → Slack" for one bot, using a saved workspace token when available. */
export function SlackSetupDialogSurface({
  Flow,
  bot,
  teamId,
  open,
  onOpenChange,
  onLocalBrowserOpen
}: SlackSetupDialogProps & { Flow: ComponentType<SlackSetupFlowProps> }): React.JSX.Element {
  // Its links come back to its own wait, so an "Open Orca" return is not confirmed here.
  useConnectorSetupOpen(open, false)
  const t = useTranslate()
  const [tokenPage, setTokenPage] = useState<{ local?: BrowserOpenResult } | null>(null)
  const [tokenDraft, setTokenDraft] = useState<string>()
  const local = tokenPage?.local
  const localPageFailed = useAppStoreKey('browserPagesByWorkspace', (browserPagesByWorkspace) =>
    local
      ? !browserPagesByWorkspace[local.browserWorkspaceId]?.some(
          (page) => page.id === local.browserPageId && !page.loadError
        )
      : false
  )
  // A local tab is visible before it can report a network error. Return to the form if it fails.
  useEffect(() => {
    if (localPageFailed) {
      setTokenPage(null)
    }
  }, [localPageFailed])
  const tokenPageOpen = tokenPage !== null && !localPageFailed
  useEffect(() => {
    if (!tokenPageOpen || !local) {
      return
    }
    // The modal must release focus before an already-active tab can receive it again.
    const frame = requestAnimationFrame(() => focusOpenedBrowserLink(local))
    return () => cancelAnimationFrame(frame)
  }, [local, tokenPageOpen])
  const changeOpen = (next: boolean): void => {
    if (!next) {
      setTokenPage(null)
      setTokenDraft(undefined)
    }
    onOpenChange(next)
  }
  const close = (): void => changeOpen(false)
  const { hostId, id } = bot
  useEffect(() => {
    if (!open) {
      forgetOpenedSlackPages({ hostId, id })
    }
    return () => forgetOpenedSlackPages({ hostId, id })
  }, [open, hostId, id])
  const title =
    teamId === undefined && botSlackApps(bot).length > 0
      ? t('bots.slack.setup.connectAnother', 'Connect another Slack workspace')
      : t('bots.slack.setup.connect', 'Connect Slack')
  // Away while Slack's page is in Orca's browser; the flow says when to come back.
  const aside = useSetupStepAside()
  const tokenBrowser = {
    bot: { hostId, id },
    draft: tokenDraft,
    onLocalBrowserOpen,
    clearSavedDraft: () => {
      if (tokenDraft) {
        setTokenDraft('')
      }
    },
    stepAside: (token: string, localPage?: BrowserOpenResult) => {
      setTokenDraft(token)
      setTokenPage({ local: localPage })
    }
  }
  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={changeOpen}
      aside={
        tokenPageOpen
          ? {
              ...aside,
              away: true,
              comeBack: () => setTokenPage(null)
            }
          : aside
      }
      pillAboveWorkspace={tokenPageOpen}
      pillResumeLabel={t('bots.slack.setup.continue', 'Continue setup')}
      connector={SLACK}
      service="Slack"
      botName={bot.name}
      waiting
    >
      {tokenPageOpen ? null : (
        <OrcaCloudSignInGate
          hostId={bot.hostId}
          title={title}
          reason={orcaCloudSignInReason('slack')}
          onCancel={close}
        >
          <Flow
            bot={bot}
            teamId={teamId}
            title={title}
            onClose={close}
            aside={aside}
            tokenBrowser={tokenBrowser}
            forgetTokenDraft={() => setTokenDraft(undefined)}
          />
        </OrcaCloudSignInGate>
      )}
    </ConnectorSetupDialog>
  )
}
