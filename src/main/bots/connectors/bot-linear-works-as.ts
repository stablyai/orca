import type { ConnectorWorksAs } from '#shared/connectors/connector-works-as'
import type { LinearSignIn } from '../../linear/accounts/linear-sign-in'

/** The one rule for whose Linear a bot works with: this computer's sign-in, never for a team's bot.
 *  `linkedName`: the owner's linked Linear user, whose login an older Orca kept without a name. */
export function linearWorksAs(
  signIn: LinearSignIn | null,
  linkedName: string,
  onTeam: boolean
): ConnectorWorksAs {
  return onTeam || !signIn
    ? { kind: 'bot', canSignIn: !onTeam }
    : { kind: signIn.stopped ? 'stopped' : 'account', name: signIn.name ?? linkedName }
}
