import { getCredentialError, usesApiKey } from './linear-token-store'
import { getWorkspaceFile, getWorkspaceState } from './linear-workspace-registry'

/** This computer's sign-in to a Linear workspace, as loadCredential picks it. `name`: whose it is, where
 *  that was kept. `stopped`: it no longer works, and nobody signed out. */
export type LinearSignIn = { name?: string; stopped: boolean }

export async function readLinearSignIn(workspaceId: string): Promise<LinearSignIn | null> {
  const { workspaces } = await getWorkspaceState()
  // The workspace's own record comes first, also one that ended; an old key may be of the same organization.
  const own = workspaces.find((workspace) => workspace.id === workspaceId)
  const ended = own
    ? undefined
    : (await getWorkspaceFile()).workspaces.find(
        (workspace) => workspace.id === workspaceId && workspace.loginEnded
      )
  if (ended) {
    return { name: ended.loginName, stopped: true }
  }
  const saved = own ?? workspaces.find((workspace) => workspace.organizationId === workspaceId)
  if (!saved) {
    return null
  }
  return {
    name: (await usesApiKey(saved.id)) ? (saved.keyName ?? saved.displayName) : saved.loginName,
    stopped: (await getCredentialError(saved.id)) !== undefined
  }
}
