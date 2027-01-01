// The services a bot works in under its own name, as no account is connected there. Its rules are built
// without waiting, so they say what was read last; a chat's launch reads it first.
import { botLinearWorkspaces, type Bot } from '#shared/bot-types'
import type { BotOwnNames } from '#shared/bots/access/bot-own-names'
import { CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE } from '#shared/connectors/connector-works-as'
import { linearWorksAs } from '../connectors/bot-linear-works-as'
import { botGitHubOf } from '../github/bot-github-runtime'

type Host = Parameters<typeof botGitHubOf>[0]

const lastRead = new WeakMap<Host, Map<string, BotOwnNames>>()

const isOn = (host: Host) =>
  host.getConnectorCloud()?.cloudFeatures()?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE) === true

/** `onServer`: `orca serve`, where a bot's gh stays the server's own. */
export async function readBotOwnNames(
  host: Host,
  bot: Bot,
  onServer: boolean
): Promise<BotOwnNames | undefined> {
  if (!isOn(host)) {
    return undefined
  }
  const { readLinearSignIn } = await import('../../linear/accounts/linear-sign-in')
  const onTeam = host.records.shareRoles.onTeam(bot.id)
  const [github, ...linear] = await Promise.all([
    onServer ? null : botGitHubOf(host).worksAs([bot]),
    ...botLinearWorkspaces(bot).map(
      async ({ workspaceId }) =>
        linearWorksAs(await readLinearSignIn(workspaceId), '', onTeam).kind === 'bot'
    )
  ])
  const names = {
    github: github?.worksAs?.[0]?.as.kind === 'bot',
    linear: linear.length > 0 && linear.every(Boolean)
  }
  const known = lastRead.get(host) ?? new Map<string, BotOwnNames>()
  lastRead.set(host, known.set(bot.id, names))
  return names
}

/** As last read, and read again for the next turn; undefined while it is off. */
export function knownBotOwnNames(host: Host, bot: Bot, onServer: boolean): BotOwnNames | undefined {
  if (!isOn(host)) {
    return undefined
  }
  void readBotOwnNames(host, bot, onServer).catch(() => undefined)
  return lastRead.get(host)?.get(bot.id)
}
