import React, { useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { useTranslate } from '@/i18n/use-translate'
import { readBots, setBotConnection, updateBot } from '@/lib/bot-catalog'
import { useMaySetBotConnection } from '@/lib/bot-host-status'
import { isSameBot } from '@/lib/bot-hosts'
import { type BotLinearView, useBotLinear } from '@/lib/bot-linear-state'
import { botLinearWorkspaces, botMemberSource, type Bot, type BotLinear } from '#shared/bot-types'
import { connectorAddAccessLabel } from '../connectors/bot-connectors'
import { useConnectorSetup } from '../connectors/ConnectorSetupDialogs'
import { BotConnectorRow } from '../connectors/BotConnectorRow'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { botErrorMessage } from '../core/bot-presentation'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { linearWorkspaceDescription, linearHowToAsk, linearWorkspaceLabel } from './bot-linear-copy'
import { BotLinearSetupDialog } from './BotLinearSetupDialog'
import { useLinearWhoCanAsk } from './use-linear-who-can-ask'
import type { BotWhoCanAskService } from '../access/BotWhoCanAskList'
import { LinearWorksAsLine } from './LinearWorksAsLine'
import { linearCardFace, type LinearCardFace } from './bot-linear-card-face'

/** One Linear row's state and its people, for the row and for Who can ask. */
export function useLinearCard(
  bot: Bot,
  linear: BotLinear
): { view: BotLinearView; face: LinearCardFace; people: BotWhoCanAskService } {
  const view = useBotLinear(bot.hostId)
  const hostName = useBotHostLabel(bot.hostId)
  const face = linearCardFace(linear, view, hostName)
  const people = useLinearWhoCanAsk(bot, linear, face.linked)
  return { view, face, people }
}

/** Settings › Bots › Connectors › Linear: the bot's Linear workspace, how to ask it, and its Linear people with access. */
export function BotLinearCard({
  bot,
  linear,
  title,
  defaultOpen
}: {
  bot: Bot
  linear: BotLinear
  /** The row's title from the bot's connector list; see botConnectorTitles. */
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const { view, face, people } = useLinearCard(bot, linear)
  const mayRemove = useMaySetBotConnection(bot)
  const [setupOpen, setSetupOpen] = useState(false)
  const worksAs =
    view.status === 'ready' && face.linked
      ? view.linear.worksAs?.find(
          (entry) => entry.botId === bot.id && entry.workspaceId === linear.workspaceId
        )?.as
      : undefined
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
    if (confirmed && bot.shareViewer) {
      await setBotConnection(bot, { source: 'linear', id: linear.workspaceId, on: false }).catch(
        (error: unknown) => toast.error(botErrorMessage(error))
      )
    } else if (confirmed) {
      const current = readBots().find((entry) => isSameBot(entry, bot)) ?? bot
      await updateBot(bot, {
        linearWorkspaces: botLinearWorkspaces(current).filter(
          (entry) => entry.workspaceId !== linear.workspaceId
        ),
        // Only who leaves: the whole list would let back in people taken off elsewhere meanwhile.
        removeMembers: current.members
          .filter(
            (member) =>
              botMemberSource(member) === 'linear' && member.workspaceId === linear.workspaceId
          )
          .map(({ id, workspaceId }) => ({ id, source: 'linear', workspaceId }))
      }).catch((error: unknown) => toast.error(botErrorMessage(error)))
    }
  }

  return (
    <BotConnectorRow
      connector={{ id: 'linear', Icon: LinearIcon }}
      name={title ?? 'Linear'}
      description={
        !face.linked && face.status?.tone === 'attention'
          ? linearWorkspaceDescription(face.status.label, linear.urlKey)
          : face.description
      }
      status={face.status}
      lead={worksAs ? <LinearWorksAsLine bot={bot} worksAs={worksAs} /> : null}
      checking={view.status === 'loading'}
      fix={
        face.status?.tone === 'attention' && !bot.shareViewer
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
      // Signs in as the owner.
      add={
        bot.shareViewer
          ? undefined
          : { label: connectorAddAccessLabel('linear'), onClick: () => addAccess.start('linear') }
      }
      remove={
        mayRemove
          ? {
              label: t('bots.connector.removeFrom', 'Remove from {{place}}…', {
                place: linear.workspaceName
              }),
              onSelect: () => void remove()
            }
          : undefined
      }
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
