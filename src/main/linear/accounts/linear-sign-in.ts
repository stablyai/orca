import { getCredentialError, usesApiKey } from './linear-token-store'
import { getWorkspaceFile, getWorkspaceState } from './linear-workspace-registry'

/** This computer's sign-in to a Linear workspace, as loadCredential picks it. `name`: whose it is, where
 *  that was kept. `stopped`: it no longer works, and nobody signed out. */
export type LinearSignIn = { name?: string; stopped: boolean }

export async function readLinearSignIn(workspaceId: string): Promise<LinearSignIn | null> {
  const saved = (await getWorkspaceState()).workspaces.find(
    (workspace) => workspace.id === workspaceId || workspace.organizationId === workspaceId
  )
  if (!saved) {
    const ended = (await getWorkspaceFile()).workspaces.find(
      (workspace) => workspace.id === workspaceId && workspace.loginEnded
    )
    return ended ? { name: ended.loginName, stopped: true } : null
  }
  return {
    name: (await usesApiKey(saved.id)) ? (saved.keyName ?? saved.displayName) : saved.loginName,
    stopped: (await getCredentialError(saved.id)) !== undefined
  }
}
