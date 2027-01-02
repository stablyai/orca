import React from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { setBotConnection, updateBot } from '@/lib/bot-catalog'
import { useBotGitHub } from '@/lib/bots/connectors/bot-github-state'
import { useMaySetBotConnection } from '@/lib/bot-host-status'
import type { Bot } from '#shared/bot-types'
import { botErrorMessage } from '../core/bot-presentation'
import { BotAppRowButton } from '../apps/BotAppRow'

/** Orgs taken off the bot that still have Orca installed: Add back puts the bot there again, no GitHub trip.
 *  Each spans Add apps' grid, under GitHub's name. */
export function RemovedGitHubOrgs({ bot }: { bot: Bot }): React.JSX.Element | null {
  const t = useTranslate()
  const view = useBotGitHub(bot.hostId)
  const mayAddBack = useMaySetBotConnection(bot)
  const removed = bot.github?.removedInstallationIds ?? []
  const orgs =
    view.status === 'ready'
      ? view.github.installations.filter((entry) => removed.includes(entry.installationId))
      : []
  if (orgs.length === 0 || !mayAddBack) {
    return null
  }
  return (
    <>
      {orgs.map((org) => (
        <li
          key={org.installationId}
          data-github-recovery
          className="col-span-full flex items-center gap-3 rounded-md py-1.5 pr-2 pl-15 text-foreground"
        >
          <span className="min-w-0 flex-1 truncate text-sm">{org.accountLogin}</span>
          <BotAppRowButton
            aria-label={t('bots.connectors.addBackNamed', 'Add {{name}} back', {
              name: org.accountLogin
            })}
            onClick={() =>
              void (
                bot.shareViewer
                  ? setBotConnection(bot, { source: 'github', id: org.installationId, on: true })
                  : updateBot(bot, {
                      github: {
                        removedInstallationIds: removed.filter((id) => id !== org.installationId)
                      }
                    })
              ).catch((error: unknown) => toast.error(botErrorMessage(error)))
            }
          >
            {t('bots.connectors.addBack', 'Add back')}
          </BotAppRowButton>
        </li>
      ))}
    </>
  )
}
