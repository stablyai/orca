// @protected-copy: drawn inside the security-surface setup dialog
import { useEffect, useState, type ComponentType, type ComponentProps } from 'react'
import { SlackIcon } from '@/components/icons/SlackIcon'
import { useTranslate } from '@/i18n/use-translate'
import { botSlackApps, type Bot } from '../../../../../shared/bot-types'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { OrcaCloudSignInGate, orcaCloudSignInReason } from '../orca-cloud-sign-in'
import type { SlackConfigTokenForm } from './SlackConfigTokenForm'
import { forgetOpenedSlackPages } from './slack-opened-pages'

const SLACK = { id: 'slack', Icon: SlackIcon } as const

export type SlackSetupDialogProps = {
  bot: Bot
  /** A workspace the bot is already in; none adds it to Slack, or to another workspace. */
  teamId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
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
  onOpenChange
}: SlackSetupDialogProps & { Flow: ComponentType<SlackSetupFlowProps> }): React.JSX.Element {
  const t = useTranslate()
  const [tokenPageOpen, setTokenPageOpen] = useState(false)
  const [tokenDraft, setTokenDraft] = useState<string>()
  const changeOpen = (next: boolean): void => {
    if (!next) {
      setTokenPageOpen(false)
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
    clearSavedDraft: () => {
      if (tokenDraft) {
        setTokenDraft('')
      }
    },
    stepAside: (token: string) => {
      setTokenDraft(token)
      setTokenPageOpen(true)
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
              comeBack: () => setTokenPageOpen(false)
            }
          : aside
      }
      pillAboveWorkspace={tokenPageOpen}
      connector={SLACK}
      service="Slack"
      botName={bot.name}
      waiting
    >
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
    </ConnectorSetupDialog>
  )
}
