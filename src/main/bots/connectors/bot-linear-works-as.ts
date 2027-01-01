import type { LinearConnectionStatus } from '#shared/linear/workspace-types'
import type { ConnectorWorksAs } from '#shared/connectors/connector-works-as'

/** The one rule for whose Linear a bot works with: this computer's sign-in, never for a team's bot. */
export function linearWorksAs(
  status: Pick<LinearConnectionStatus, 'workspaces'>,
  workspaceId: string,
  onTeam: boolean
): ConnectorWorksAs {
  const signedIn = onTeam
    ? undefined
    : status.workspaces?.find(
        (workspace) => workspace.id === workspaceId || workspace.organizationId === workspaceId
      )
  if (!signedIn) {
    return { kind: 'bot', canSignIn: !onTeam }
  }
  return { kind: signedIn.credentialError ? 'stopped' : 'account', name: signedIn.displayName }
}
