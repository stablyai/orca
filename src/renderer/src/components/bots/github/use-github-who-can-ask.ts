import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { useBotGitHubRead } from '@/lib/bots/connectors/bot-github-state'
import { botGitHubCalls } from '@/lib/bot-connector-host-calls'
import { gitHubMembersOf, type Bot } from '#shared/bot-types'
import {
  gitHubAccountWorkedAs,
  gitHubLinkedAccounts,
  gitHubUserFor,
  gitHubWorksAsOf,
  hasConnectedGitHubAccount
} from '#shared/connector-bot-github-contract'
import { CONNECTOR_CLIENT_LIMITS } from '#shared/connectors/connector-cloud-contract'
import type { BotWhoCanAskService } from '../access/BotWhoCanAskList'
import { botGitHubErrorMessage } from './bot-github-copy'

/** A bot's GitHub row › People with access: the GitHub users the owner lets ask it, saved by numeric id.
 *  `linked`: linked and installed, so the bot is reachable on GitHub. `installationId`: one org's row. */
export function useGitHubWhoCanAsk(
  bot: Bot,
  linked: boolean,
  installationId?: string
): BotWhoCanAskService {
  const t = useTranslate()
  const { hostId, name } = bot
  const hostName = useBotHostLabel(hostId)
  const view = useBotGitHubRead(hostId)
  const github = view.status === 'ready' ? view.github : null
  // Each linked login is the owner; an org's row names the one that sees it.
  const shown = github ? gitHubUserFor(github, installationId) : null
  const ownerId = shown?.userId ?? null
  const ownerName = shown?.login ?? null
  const worksAs = gitHubWorksAsOf(github, bot.id)
  const gitHubAs = gitHubAccountWorkedAs(github, bot.id)
  const asSomeoneElse =
    (worksAs?.kind === 'bot' && gitHubAs !== undefined) || hasConnectedGitHubAccount(worksAs)
  const otherOwnerIds = useMemo(
    () =>
      (github ? gitHubLinkedAccounts(github) : [])
        .filter((entry) => entry.userId !== ownerId)
        .map((entry) => entry.userId),
    [github, ownerId]
  )
  return useMemo(
    (): BotWhoCanAskService => ({
      listed: (members) => gitHubMembersOf(members, installationId),
      stamp:
        installationId === undefined
          ? { source: 'github' }
          : { source: 'github', workspaceId: installationId },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: (query) => botGitHubCalls(hostId).users({ query }),
      errorMessage: (code) => botGitHubErrorMessage(code, hostName),
      searchPlaceholder: t('bots.github.whoCanAsk.search', 'Search by GitHub username'),
      peopleHeading: t('bots.github.whoCanAsk.found', 'People on GitHub'),
      noMatch: (query) => ({
        title: t('bots.github.whoCanAsk.noUser', 'No GitHub user named “{{query}}”', {
          query
        }),
        detail: t('bots.github.whoCanAsk.exactOnly', 'GitHub finds people by their exact username.')
      }),
      idleHint: {
        title: t('bots.github.whoCanAsk.typeUsername', 'Type a GitHub username'),
        detail: t('bots.github.whoCanAsk.exactOnly', 'GitHub finds people by their exact username.')
      },
      ownerId,
      otherOwnerIds,
      ownerName,
      kind: 'github',
      ownNameIn: asSomeoneElse ? 'GitHub' : undefined,
      gitHubAs,
      connector: 'GitHub',
      workspace: null,
      outsiders: linked
        ? t(
            'bots.whoCanAsk.outsidersPublic',
            'Anyone else who mentions {{name}} is told, publicly, to ask you first.',
            { name }
          )
        : null,
      notYet: t(
        'bots.github.whoCanAsk.needsSetup',
        'Finish setup to link your GitHub account, then pick people here.'
      )
    }),
    [
      hostId,
      name,
      hostName,
      linked,
      installationId,
      ownerId,
      otherOwnerIds,
      ownerName,
      asSomeoneElse,
      gitHubAs,
      t
    ]
  )
}
