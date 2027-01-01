// As whom a bot works in GitHub and Linear, for its rules and `orca bot connectors`. Rules are built
// without waiting: they take what was last read and leave out the rest.
import { botLinearWorkspaces, type Bot } from '#shared/bot-types'
import type { BotOwnNames, BotWorksAs } from '#shared/bots/access/bot-own-names'
import type { LocalSignIns } from '#shared/bots/connectors/bot-connectors-view'
import type { LinearSignIn } from '../../linear/accounts/linear-sign-in'
import { linearWorksAs } from '../connectors/bot-linear-works-as'
import { knownGhSignIn, readGhSignIn } from '../connectors/bot-local-sign-ins'
import { botGitHubOf } from '../github/bot-github-runtime'
import { takesAppSignIn } from '../github/bot-github-sign-in'

type Host = Parameters<typeof botGitHubOf>[0]

// By workspace, whichever bot asked; dropped when a sign-in of this computer changes.
const linearSignIns = new Map<string, { signIn: LinearSignIn | null; isCurrent: () => boolean }>()

async function readLinear(workspaceId: string): Promise<LinearSignIn | null> {
  const [{ readLinearSignIn }, { workspaceFileWrites }] = await Promise.all([
    import('../../linear/accounts/linear-sign-in'),
    import('../../linear/accounts/linear-workspace-registry')
  ])
  const writes = workspaceFileWrites()
  const signIn = await readLinearSignIn(workspaceId)
  linearSignIns.set(workspaceId, { signIn, isCurrent: () => workspaceFileWrites() === writes })
  return signIn
}

/** `onServer`: `orca serve`, where a bot's gh stays the server's own. */
export async function readBotOwnNames(
  host: Host,
  bot: Bot,
  onServer: boolean
): Promise<BotOwnNames | undefined> {
  if (!botGitHubOf(host).isOn()) {
    return undefined
  }
  const [gh, ...linear] = await Promise.all([
    mayBeApp(host, bot, onServer) ? readGhSignIn() : undefined,
    ...botLinearWorkspaces(bot).map(({ workspaceId }) => readLinear(workspaceId))
  ])
  return ownNames(host, bot, onServer, gh, linear)
}

/** As last read, and read again for the next turn; undefined while it is off. */
export function knownBotOwnNames(host: Host, bot: Bot, onServer: boolean): BotOwnNames | undefined {
  if (!botGitHubOf(host).isOn()) {
    return undefined
  }
  const linear = botLinearWorkspaces(bot).map(({ workspaceId }) => {
    const known = linearSignIns.get(workspaceId)
    void readLinear(workspaceId).catch(() => undefined)
    return known?.isCurrent() ? known.signIn : undefined
  })
  const gh = mayBeApp(host, bot, onServer) ? knownGhSignIn() : undefined
  return ownNames(host, bot, onServer, gh, linear)
}

const mayBeApp = (host: Host, bot: Bot, onServer: boolean): boolean =>
  !onServer && takesAppSignIn(bot.agent) && botGitHubOf(host).mayWorkAsApp(bot)

function ownNames(
  host: Host,
  bot: Bot,
  onServer: boolean,
  gh: LocalSignIns['gh'],
  linear: readonly (LinearSignIn | null | undefined)[]
): BotOwnNames {
  return {
    github: !mayBeApp(host, bot, onServer) || gh === 'signed-in' ? 'owner' : gh ? 'bot' : undefined,
    linear: linearName(linear, host.records.shareRoles.onTeam(bot.id))
  }
}

/** One answer for all its workspaces, or none. */
function linearName(
  signIns: readonly (LinearSignIn | null | undefined)[],
  onTeam: boolean
): BotWorksAs | undefined {
  if (signIns.length === 0) {
    return onTeam ? undefined : 'owner'
  }
  const [first, ...others] = signIns.map((signIn): BotWorksAs | undefined => {
    if (signIn === undefined && !onTeam) {
      return undefined
    }
    const as = linearWorksAs(signIn ?? null, '', onTeam)
    return as.kind === 'account' ? 'owner' : as.kind === 'stopped' ? { stopped: as.name } : 'bot'
  })
  return others.every((other) => JSON.stringify(other) === JSON.stringify(first))
    ? first
    : undefined
}
