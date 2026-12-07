import React, { useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { type BotLinearView, useBotLinear } from '@/lib/bot-linear-state'
import { useHostOrcaAccount } from '@/lib/signed-in-orca-account'
import { otherAccountOwner } from '../../../../../shared/bot-link-owners'
import {
  botLinearWorkspaces,
  botMemberSource,
  type Bot,
  type BotLinearLink
} from '../../../../../shared/bot-types'
import { connectorAddAccessLabel } from '../bot-connectors'
import { useConnectorSetup } from '../ConnectorSetupDialogs'
import { BotConnectorRow } from '../BotConnectorRow'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { botErrorMessage } from '../bot-presentation'
import { useBotHostLabel } from '../use-bot-host-label'
import { linearHowToAsk, linearWorkspaceLabel } from './bot-linear-copy'
import { BotLinearSetupDialog } from './BotLinearSetupDialog'
import { useLinearWhoCanAsk } from './use-linear-who-can-ask'
import { otherAccountWhoCanAsk, type BotWhoCanAskService } from '../BotWhoCanAskList'
import { otherAccountConnectorFace } from '../orca-cloud-sign-in'
import { linearCardFace, type LinearCardFace } from './bot-linear-card-face'

export { linearCardFace }

/** One Linear row's state and its people, for the row and for Who can ask. */
export function useLinearCard(
  bot: Bot,
  linear: BotLinearLink
): {
  view: BotLinearView
  face: LinearCardFace
  people: BotWhoCanAskService
  otherOwner: boolean
  ownerPending: boolean
} {
  const view = useBotLinear(bot.hostId)
  const hostName = useBotHostLabel(bot.hostId)
  const account = useHostOrcaAccount(bot.hostId)
  const other = otherAccountOwner(linear, account.userId)
  const ownerPending = !account.settled
  const face: LinearCardFace = other
    ? { ...otherAccountConnectorFace(other), linked: false }
    : linearCardFace(linear, view, hostName)
  const basePeople = useLinearWhoCanAsk(bot.hostId, linear, face.linked)
  const people = other || ownerPending ? otherAccountWhoCanAsk(basePeople) : basePeople
  return { view, face, people, otherOwner: other !== null, ownerPending }
}

/** Settings › Bots › Connectors › Linear: the bot's Linear workspace, how to ask it, and its Linear people with access. */
export function BotLinearCard({
  bot,
  linear,
  title,
  defaultOpen
}: {
  bot: Bot
  linear: BotLinearLink
  /** The row's title from the bot's connector list; see botConnectorTitles. */
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const { view, face, people, otherOwner, ownerPending } = useLinearCard(bot, linear)
  const locked = otherOwner || ownerPending
  const [setupOpen, setSetupOpen] = useState(false)
  // Another workspace, through the same setup as Add connector.
  const addAccess = useConnectorSetup(bot)

  const remove = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('bots.slack.connection.removeFromTitle', 'Remove {{name}} from {{place}}?', {
        name: bot.name,
        place: linear.workspaceName
      }),
      description: t(
        'bots.linear.connection.removeNote',
        'People in {{workspace}} can no longer hand it issues, and its Linear people are cleared. Orca stays installed there.',
        { workspace: linearWorkspaceLabel(linear.workspaceName, linear.urlKey) }
      ),
      confirmLabel: t('bots.linear.connection.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (confirmed) {
      await updateBot(bot, {
        linearWorkspaces: botLinearWorkspaces(bot).filter(
          (entry) => entry.workspaceId !== linear.workspaceId
        ),
        members: bot.members.filter(
          (member) =>
            botMemberSource(member) !== 'linear' || member.workspaceId !== linear.workspaceId
        )
      }).catch((error: unknown) => toast.error(botErrorMessage(error)))
    }
  }

  return (
    <BotConnectorRow
      connector={{ id: 'linear', Icon: LinearIcon }}
      name={title ?? 'Linear'}
      description={face.description}
      status={face.status}
      checking={!otherOwner && (ownerPending || view.status === 'loading')}
      fix={
        !locked && face.status?.tone === 'attention'
          ? {
              label: t('bots.linear.connection.finishSetup', 'Finish setup'),
              onClick: () => setSetupOpen(true)
            }
          : null
      }
      bot={bot}
      howToAsk={linearHowToAsk(bot)}
      people={people}
      defaultOpen={defaultOpen}
      add={
        locked
          ? null
          : { label: connectorAddAccessLabel('linear'), onClick: () => addAccess.start('linear') }
      }
      remove={{
        label: t('bots.connector.removeFrom', 'Remove from {{place}}…', {
          place: linear.workspaceName
        }),
        onSelect: () => void remove(),
        disabled: locked
      }}
    >
      <BotLinearSetupDialog
        bot={bot}
        workspaceId={linear.workspaceId}
        open={setupOpen}
        onOpenChange={setSetupOpen}
      />
      {addAccess.dialogs}
    </BotConnectorRow>
  )
}
