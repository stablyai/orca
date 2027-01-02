import { inCredentialFileOrder } from '../../credentials/credential-file-io'
// The person's own Linear login that Connect Linear hands this Mac (read,write, refreshed here with
// the app's client id alone). An API key saved for the same workspace always comes first.
import { readFile, unlink } from 'node:fs/promises'
import {
  readStoredCredentialToken,
  saveCredentialWithListEntry,
  writeEncryptedCredential
} from '../../credentials/integration-credential-file'
import {
  ConnectLoginSchema,
  type ConnectLogin
} from '../../../../cloud/packages/connector-contract/src/connect-login-seal'
import { ensureWorkspaceTokenDir, getWorkspaceLoginPath } from './linear-credential-paths'
import {
  getWorkspaceFile,
  inWorkspaceRegistryOrder,
  saveLoginEnd,
  workspaceLoginFileCache
} from './linear-workspace-registry'
import type { ConnectorConnectRedeem } from '../../../../cloud/packages/connector-contract/src/connect-messages'
import { ensureOrcaUserDir } from '../../credentials/orca-user-directory'

export type LinearLogin = ConnectLogin

async function refreshTokenOnDisk(workspaceId: string): Promise<string | undefined> {
  try {
    const raw = await readFile(getWorkspaceLoginPath(workspaceId))
    const token = await readStoredCredentialToken('Linear', raw)
    return token ? ConnectLoginSchema.parse(JSON.parse(token)).refreshToken : undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

export async function saveWorkspaceLogin(
  workspaceId: string,
  login: LinearLogin,
  expectedRefreshToken?: string
): Promise<void> {
  return inCredentialFileOrder(`${getWorkspaceLoginPath(workspaceId)}.mutation`, async () => {
    if (
      expectedRefreshToken !== undefined &&
      (await refreshTokenOnDisk(workspaceId)) !== expectedRefreshToken
    ) {
      return
    }
    await ensureOrcaUserDir()
    await ensureWorkspaceTokenDir()
    await writeEncryptedCredential(
      'Linear',
      getWorkspaceLoginPath(workspaceId),
      JSON.stringify(login)
    )
    workspaceLoginFileCache.forget(workspaceId)
  })
}

/** The saved login, or null when there is none or it can't be read. */
export async function readWorkspaceLogin(workspaceId: string): Promise<LinearLogin | null> {
  const raw = await workspaceLoginFileCache.read(workspaceId)
  return raw === null ? null : parseLogin(raw)
}

function parseLogin(raw: string): LinearLogin | null {
  try {
    return ConnectLoginSchema.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}

export async function setWorkspaceLoginError(
  workspaceId: string,
  accessToken: string,
  error: string | undefined
): Promise<void> {
  await workspaceLoginFileCache.setError(
    workspaceId,
    (raw) => parseLogin(raw)?.accessToken === accessToken,
    error
  )
}

export async function hasWorkspaceLogin(workspaceId: string): Promise<boolean> {
  return workspaceLoginFileCache.has(workspaceId)
}

export async function clearWorkspaceLogin(
  workspaceId: string,
  expectedRefreshToken?: string
): Promise<void> {
  return inCredentialFileOrder(`${getWorkspaceLoginPath(workspaceId)}.mutation`, async () => {
    if (
      expectedRefreshToken !== undefined &&
      (await refreshTokenOnDisk(workspaceId)) !== expectedRefreshToken
    ) {
      return
    }
    workspaceLoginFileCache.forget(workspaceId)
    try {
      await unlink(getWorkspaceLoginPath(workspaceId))
    } catch {
      // Nothing saved.
    }
  })
}

/** The person unlinked Linear: unlike a login Linear ended, nothing of it is kept. */
export async function disconnectLinearLogin(workspaceId: string): Promise<void> {
  await clearWorkspaceLogin(workspaceId)
  await saveLoginEnd(workspaceId, null)
}

/** Keeps the login Connect Linear handed over, for the workspace the person signed in to. */
export async function keepConnectedLinearLogin(
  login: LinearLogin,
  linked: Pick<ConnectorConnectRedeem, 'identity' | 'workspace'>
): Promise<void> {
  const { workspace, identity } = linked
  if (!workspace) {
    return
  }
  await inWorkspaceRegistryOrder((upsert) =>
    saveCredentialWithListEntry(getWorkspaceLoginPath(workspace.id), {
      readList: getWorkspaceFile,
      saveCredential: () => saveWorkspaceLogin(workspace.id, login),
      saveEntry: async () => {
        const saved = (await getWorkspaceFile()).workspaces.find(
          (entry) => entry.id === workspace.id
        )
        // An entry already there still gets a new revision, so open Linear lists read again.
        await upsert(
          saved ?? {
            id: workspace.id,
            organizationId: workspace.id,
            organizationName: workspace.name,
            ...(workspace.urlKey ? { organizationUrlKey: workspace.urlKey } : {}),
            displayName: identity.handle,
            email: identity.email ?? null
          },
          { keepActive: true, loginName: identity.name }
        )
      }
    })
  )
}
