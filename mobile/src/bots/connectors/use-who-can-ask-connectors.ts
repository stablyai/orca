// The reads behind Who can ask's lists: the agent's Slack, and the owner's Linear and GitHub links, the
// same answers Connectors and Needs you show.
import type { Translate } from '../../i18n/mobile-i18n'
import {
  BOTS_CHAT_APP_PEOPLE_RUNTIME_CAPABILITY,
  BOTS_TEAMS_PEOPLE_RUNTIME_CAPABILITY
} from '../../../../src/shared/bot-runtime-capabilities'
import {
  botDiscordServers,
  botLinearWorkspaces,
  botSlackApps
} from '../../../../src/shared/bot-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useReadsAtMostEveryMinute } from './phone-connector-reads'
import { usePhoneBotSlack } from './use-phone-bot-slack'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import {
  usePhoneDiscordAccount,
  usePhoneGitHubAccount,
  usePhoneLinearAccount,
  type PhoneAccountView
} from './use-phone-connector-account'
import { useHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useHostBotsEntry } from '../core/host-bot-store'
import type { PhoneBot } from '../core/host-bots-operations'
import { whoCanAskConnectors, type WhoCanAskConnector } from './who-can-ask-connectors'

const linkRead = <T>(view: PhoneAccountView<T>) => ({
  value: view.status === 'ready' ? view.value : null,
  checking: view.status === 'loading'
})

export function useWhoCanAskConnectors(
  client: RpcClient | null,
  bot: PhoneBot,
  route: { reads: number; hostKey: string },
  hostName: string,
  t: Translate
): WhoCanAskConnector[] {
  const { reads, hostKey } = route
  // The owner's links are an Orca Cloud call each: read as the page opens, then at most once a minute.
  const again = useReadsAtMostEveryMinute(reads)
  const slack = usePhoneBotSlack(client, hostKey, bot.id, reads, botSlackApps(bot).length > 0)
  const linear = usePhoneLinearAccount(client, hostKey, botLinearWorkspaces(bot).length > 0, again)
  const github = usePhoneGitHubAccount(client, hostKey, bot.github !== null, again)
  const canFind = useRouteCapability(BOTS_CHAT_APP_PEOPLE_RUNTIME_CAPABILITY)
  const canFindTeams = useRouteCapability(BOTS_TEAMS_PEOPLE_RUNTIME_CAPABILITY)
  // Only a computer that would say so: an older one says nothing of Teams, whatever relays to it.
  const saysTeams = useHostProtocolGates().hostCapabilities.includes(
    BOTS_TEAMS_PEOPLE_RUNTIME_CAPABILITY
  )
  const teamsOff = !useHostBotsEntry(hostKey)?.teams && saysTeams
  const discord = usePhoneDiscordAccount(
    client,
    hostKey,
    canFind && botDiscordServers(bot).length > 0,
    again
  )
  const discordOwnerIds =
    discord.view.status === 'ready' ? discord.view.value.accounts.map((entry) => entry.userId) : []
  return whoCanAskConnectors({
    client,
    bot,
    hostName,
    t,
    slack,
    linear: linkRead(linear.view),
    github: linkRead(github.view),
    chatApps: { canFind, discordOwnerIds },
    teams: { canFind: canFindTeams, off: teamsOff }
  })
}
