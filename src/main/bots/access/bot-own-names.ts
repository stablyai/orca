// As whom a bot works in GitHub and Linear, for its rules and `orca bot connectors`. Rules are built
// without waiting: they take what was last read and leave out the rest.
import { botLinearWorkspaces, type Bot, type BotAgent } from '#shared/bot-types'
import type { BotOwnNames, BotWorksAs } from '#shared/bots/access/bot-own-names'
import type { LocalSignIns } from '#shared/bots/connectors/bot-connectors-view'
import type { LinearSignIn } from '../../linear/accounts/linear-sign-in'
import { linearWorksAs } from '../connectors/bot-linear-works-as'
import { knownGhSignIn, lastGhSignIn } from '../connectors/bot-local-sign-ins'
import { botGitHubOf, connectedName } from '../github/bot-github-runtime'
import { takesAppSignIn } from '../github/bot-github-sign-in'

type Host = Parameters<typeof botGitHubOf>[0]

/** `agent`: the chat's own. `onServer`: `orca serve`, where a bot's gh stays the server's own.
 *  `sessionId`: a chat that already runs, which works with what it was started with. */
type BotChat = { agent: BotAgent; onServer: boolean; sessionId?: string }

type Read = LinearSignIn | null | undefined

// By workspace, whichever bot asked; dropped when a sign-in of this computer changes.
const linearSignIns = new Map<string, { signIn: LinearSignIn | null; isCurrent: () => boolean }>()
const linearReads = new Map<string, Promise<Read>>()

function readLinear(workspaceId: string): Promise<Read> {
  const read =
    linearReads.get(workspaceId) ??
    readLinearNow(workspaceId)
      // One that can't be read isn't known, and says nothing about the others.
      .catch(() => undefined)
      .finally(() => linearReads.delete(workspaceId))
  linearReads.set(workspaceId, read)
  return read
}

async function readLinearNow(workspaceId: string): Promise<LinearSignIn | null> {
  const [{ readLinearSignIn }, { workspaceFileWrites }] = await Promise.all([
    import('../../linear/accounts/linear-sign-in'),
    import('../../linear/accounts/linear-workspace-registry')
  ])
  const writes = workspaceFileWrites()
  const signIn = await readLinearSignIn(workspaceId)
  linearSignIns.set(workspaceId, { signIn, isCurrent: () => workspaceFileWrites() === writes })
  return signIn
}

function knownLinear(workspaceId: string): Read {
  const known = linearSignIns.get(workspaceId)
  void readLinear(workspaceId)
  return known?.isCurrent() ? known.signIn : undefined
}

/** `gh`: the computer's sign-in, as the caller read it. */
export async function readBotOwnNames(
  host: Host,
  bot: Bot,
  chat: BotChat,
  gh: Promise<LocalSignIns['gh']>
): Promise<BotOwnNames | undefined> {
  const gitHub = botGitHubOf(host)
  // One that can't be read isn't known either; `gitHubName` says so.
  await gitHub.accounts.byBot().catch(() => undefined)
  if (!gitHub.mayName(bot)) {
    return undefined
  }
  const onTeam = host.records.shareRoles.onTeam(bot.id)
  const workspaces = onTeam ? [] : botLinearWorkspaces(bot)
  const [signedIn, ...linear] = await Promise.all([
    gh,
    ...workspaces.map(({ workspaceId }) => readLinear(workspaceId))
  ])
  return {
    github: gitHubName(host, bot, chat, { read: () => signedIn, last: () => signedIn }),
    linear: gitHub.isOn() ? linearName(bot, onTeam, linear) : undefined
  }
}

/** As last read, and read again for the next turn; undefined while it is off. */
export function knownBotOwnNames(host: Host, bot: Bot, chat: BotChat): BotOwnNames | undefined {
  const gitHub = botGitHubOf(host)
  if (!gitHub.mayName(bot)) {
    return undefined
  }
  const onTeam = host.records.shareRoles.onTeam(bot.id)
  const workspaces = onTeam ? [] : botLinearWorkspaces(bot)
  return {
    github: gitHubName(host, bot, chat, { read: knownGhSignIn, last: lastGhSignIn }),
    linear: gitHub.isOn()
      ? linearName(
          bot,
          onTeam,
          workspaces.map(({ workspaceId }) => knownLinear(workspaceId))
        )
      : undefined
  }
}

/** Only a confirmed sign-in names the owner. `gh.last` starts no read, for a chat that can't work as the
 *  app whatever it says. */
function gitHubName(
  host: Host,
  bot: Bot,
  { agent, onServer, sessionId }: BotChat,
  gh: Record<'read' | 'last', () => LocalSignIns['gh']>
): BotWorksAs | undefined {
  const gitHub = botGitHubOf(host)
  const hasStandIn = !sessionId || gitHub.hasStandIn(sessionId)
  if (takesAppSignIn(agent) && gitHub.hasNoGitHub(bot, onServer)) {
    return hasStandIn ? 'none' : undefined
  }
  if (!onServer && takesAppSignIn(agent)) {
    const connected = gitHub.accounts.knownByBot()
    const as = connected && connectedName({ id: bot.id, agent }, connected)
    if (!connected || (as && !hasStandIn)) {
      return undefined
    }
    if (connected.get(bot.id) === null) {
      // Saved but unreadable: its git and gh refuse, and only connecting it again helps.
      return 'stopped'
    }
    if (as) {
      return { account: `@${as.name}`, ...(as.kind === 'stopped' ? { stopped: true } : {}) }
    }
  }
  if (onServer || !takesAppSignIn(agent) || !gitHub.mayWorkAsApp()) {
    return gh.last() === 'signed-in' ? 'owner' : undefined
  }
  if (host.records.shareRoles.onTeam(bot.id)) {
    return hasStandIn ? 'bot' : undefined
  }
  const signIn = gh.read()
  if (!signIn || signIn === 'signed-in') {
    return signIn && 'owner'
  }
  return hasStandIn ? 'bot' : undefined
}

/** One answer for all its workspaces, or none. */
function linearName(bot: Bot, onTeam: boolean, signIns: readonly Read[]): BotWorksAs | undefined {
  if (onTeam) {
    return botLinearWorkspaces(bot).length > 0 ? 'bot' : undefined
  }
  if (signIns.length === 0) {
    return 'owner'
  }
  const [first, ...others] = signIns.map((signIn): BotWorksAs | undefined => {
    if (signIn === undefined) {
      return undefined
    }
    const as = linearWorksAs(signIn, '', onTeam)
    return as.kind === 'account' ? 'owner' : as.kind === 'stopped' ? 'stopped' : 'bot'
  })
  return others.every((other) => other === first) ? first : undefined
}
