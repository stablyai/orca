// Which screen Teams setup shows, from the cloud's state, Microsoft's sign-in and the company it is for.
import type { BotTeamsView } from '@/lib/bots/connectors/bot-teams-state'
import type { ConnectorConnectView } from '@/lib/bots/connectors/connector-connect-state'
import type { Bot } from '#shared/bot-types'
import type { ConnectorBotTeamsCompany } from '#shared/connector-bot-teams-contract'

type TeamsSetupStep =
  | { kind: 'checking' }
  | { kind: 'failed'; code: string }
  /** Nothing begun: the name, then Microsoft's sign-in. */
  | { kind: 'prepare' }
  | { kind: 'sign-in'; allowUrl?: string }
  | { kind: 'sign-in-failed'; code: string }
  | { kind: 'company'; company: ConnectorBotTeamsCompany }

export function teamsSetupStep(
  view: BotTeamsView,
  signIn: ConnectorConnectView,
  /** The row's company, or the one a sign-in here just proved. */
  companyId: string | null
): TeamsSetupStep {
  if (signIn.status === 'waiting') {
    return { kind: 'sign-in', allowUrl: signIn.allowUrl }
  }
  if (signIn.status === 'failed') {
    return { kind: 'sign-in-failed', code: signIn.error }
  }
  // Signed in, but the cloud began nothing with it.
  if (signIn.status === 'linked' && !signIn.link.teamsSetup) {
    return { kind: 'sign-in-failed', code: 'not_begun' }
  }
  if (view.status === 'loading') {
    return { kind: 'checking' }
  }
  if (view.status !== 'ready') {
    return { kind: 'failed', code: view.status === 'off' ? 'teams_off' : view.error }
  }
  const company = view.companies.find((entry) => entry.companyId === companyId)
  return company ? { kind: 'company', company } : { kind: 'prepare' }
}

/** Whether the owner's sign-in is what the state waits for too: before these it changes nothing yet, or is
 *  the step itself. */
export const teamsOwnerCounts = (
  state: ConnectorBotTeamsCompany['state'],
  { shareViewer }: Pick<Bot, 'shareViewer'>
): boolean =>
  ['installed', 'review', 'upload', 'published'].includes(state) ||
  (state === 'consent' && shareViewer !== undefined)

/** Who ends the state, so an open setup keeps looking: Orca itself, somebody at the company, or
 *  the bot's owner. */
export const teamsStateMoves = ({
  state,
  needsOwner
}: ConnectorBotTeamsCompany): 'making' | 'admin' | null =>
  state === 'making'
    ? 'making'
    : ['consent', 'review', 'upload', 'published'].includes(state) ||
        (state === 'installed' && needsOwner)
      ? 'admin'
      : null
