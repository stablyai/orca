import { inCredentialFileOrder } from '../../credentials/credential-file-io'
import { unlink } from 'node:fs/promises'
import {
  saveCredentialWithListEntry,
  writeEncryptedCredential
} from '../../credentials/integration-credential-file'
import {
  LEGACY_WORKSPACE_ID,
  ensureWorkspaceTokenDir,
  getWorkspaceTokenPath
} from './linear-credential-paths'
import {
  clearLegacyViewerOnDisk,
  forgetLegacyViewer,
  resetLegacyViewerCache
} from './linear-legacy-viewer-store'
import { emptyWorkspaceFile } from './linear-workspace-record'
import {
  getWorkspaceFile,
  inWorkspaceRegistryOrder,
  getWorkspaceState,
  resetCredentialCaches,
  resetWorkspaceFileCacheToEmpty,
  resolveWorkspaceId,
  saveApiKeyRefusal,
  writeWorkspaceFile,
  workspaceLoginFileCache,
  workspaceTokenFileCache,
  type UpsertWorkspace
} from './linear-workspace-registry'
import type { LinearWorkspace } from '../../../shared/linear/workspace-types'
import { readCredentialFileProtection } from '../../credentials/credential-file-protection'
import {
  clearWorkspaceLogin,
  readWorkspaceLogin,
  type LinearLogin,
  setWorkspaceLoginError
} from './linear-login-store'
import { refreshLinearLogin, refreshLinearLoginIfDue } from './linear-login-refresh'
import type { SecretAtRestProtection } from '../../../shared/secure-storage/secret-at-rest-protection'
import { LINEAR_AUTHENTICATION_ERROR } from '#shared/secure-storage/integration-credential-errors'
import { ensureOrcaUserDir } from '../../credentials/orca-user-directory'

export async function saveWorkspaceToken(workspaceId: string, apiKey: string): Promise<void> {
  return inCredentialFileOrder(`${getWorkspaceTokenPath(workspaceId)}.mutation`, async () => {
    await ensureOrcaUserDir()
    if (workspaceId !== LEGACY_WORKSPACE_ID) {
      await ensureWorkspaceTokenDir()
    }
    const tokenPath = getWorkspaceTokenPath(workspaceId)
    // Credential writes restore existing file permissions and publish without truncating live contents.
    await writeEncryptedCredential('Linear', tokenPath, apiKey)
    workspaceTokenFileCache.forget(workspaceId)
  })
}

/** Files an API key Linear accepted under its workspace. */
export async function saveWorkspaceKey(
  upsert: UpsertWorkspace,
  workspace: LinearWorkspace,
  apiKey: string
): Promise<void> {
  await saveCredentialWithListEntry(getWorkspaceTokenPath(workspace.id), {
    readList: getWorkspaceFile,
    saveCredential: () => saveWorkspaceToken(workspace.id, apiKey),
    saveEntry: (file) => upsert(workspace, { select: true, keyAccepted: true, file })
  })
}

export async function loadToken(
  options: { force?: boolean; workspaceId?: string } = {}
): Promise<string | null> {
  const workspaceId = options.workspaceId ?? (await resolveWorkspaceId())
  if (!workspaceId) {
    return null
  }
  return workspaceTokenFileCache.read(workspaceId, options.force === true)
}

// How Orca calls Linear for a workspace: its API key, else the login Connect Linear saved.
// A login also carries how to swap in a fresh token when Linear refuses the one it holds.
// onAuthResult keeps whether Linear accepts it, since a refusal never deletes the saved credential.
export type LinearCredential = { onAuthResult: (accepted: boolean) => Promise<void> } & (
  | { apiKey: string }
  | { accessToken: string; reauthorize: () => Promise<string | null> }
)

async function isApiKeyRefused(workspaceId: string): Promise<boolean> {
  return (
    (await workspaceTokenFileCache.error(workspaceId)) === LINEAR_AUTHENTICATION_ERROR ||
    (await getWorkspaceFile()).workspaces.some(
      (workspace) => workspace.id === workspaceId && workspace.apiKeyRefused === true
    )
  )
}

async function recordKeyVerdict(
  workspaceId: string,
  apiKey: string,
  accepted: boolean
): Promise<void> {
  const current = await workspaceTokenFileCache.setError(
    workspaceId,
    (saved) => saved === apiKey,
    accepted ? undefined : LINEAR_AUTHENTICATION_ERROR
  )
  if (!current) {
    return
  }
  try {
    await saveApiKeyRefusal(
      workspaceId,
      async () => (await workspaceTokenFileCache.error(workspaceId)) === LINEAR_AUTHENTICATION_ERROR
    )
  } catch (error) {
    // The request itself was answered; the next answer saves its verdict again.
    console.warn('[linear] saving the API key verdict failed:', error)
  }
}

/** The working login that stands in for an API key Linear refused; null keeps the key in use. */
async function readLoginOverRefusedKey(workspaceId: string): Promise<LinearLogin | null> {
  if (
    !(await isApiKeyRefused(workspaceId)) ||
    (await workspaceLoginFileCache.error(workspaceId)) !== undefined
  ) {
    return null
  }
  return readWorkspaceLogin(workspaceId).catch(() => null)
}

/** Whether loadCredential picks the API key, not the login. */
export async function usesApiKey(workspaceId: string): Promise<boolean> {
  return (
    (await workspaceTokenFileCache.has(workspaceId)) &&
    !(await readLoginOverRefusedKey(workspaceId))
  )
}

/** What is wrong with the credential loadCredential picks. */
export async function getCredentialError(workspaceId: string): Promise<string | undefined> {
  if (!(await usesApiKey(workspaceId))) {
    return workspaceLoginFileCache.error(workspaceId)
  }
  return (
    (await workspaceTokenFileCache.error(workspaceId)) ??
    ((await isApiKeyRefused(workspaceId)) ? LINEAR_AUTHENTICATION_ERROR : undefined)
  )
}

export async function loadCredential(workspaceId: string): Promise<LinearCredential | null> {
  const loginOverKey = await readLoginOverRefusedKey(workspaceId)
  const apiKey = loginOverKey ? null : await loadToken({ force: true, workspaceId })
  if (apiKey) {
    return {
      apiKey,
      onAuthResult: (accepted) => recordKeyVerdict(workspaceId, apiKey, accepted)
    }
  }
  const login = loginOverKey ?? (await readWorkspaceLogin(workspaceId))
  if (!login) {
    return null
  }
  refreshLinearLoginIfDue(workspaceId, login)
  let current = login.accessToken
  const reauthorize = async (): Promise<string | null> => {
    const refused = current
    // Another call may already have refreshed it; refresh only a token that is still the refused one.
    const outcome =
      (await readWorkspaceLogin(workspaceId))?.accessToken === refused
        ? await refreshLinearLogin(workspaceId, undefined, true)
        : undefined
    const next = (await readWorkspaceLogin(workspaceId))?.accessToken
    if (next && next !== refused) {
      current = next
      return `Bearer ${next}`
    }
    if (outcome === 'offline') {
      // Null would surface Linear's 401 and mark a login that may still be good as refused.
      throw new Error('Linear token refresh temporarily unavailable. Please try again.')
    }
    return null
  }
  return {
    accessToken: login.accessToken,
    reauthorize,
    onAuthResult: (accepted) =>
      setWorkspaceLoginError(
        workspaceId,
        current,
        accepted ? undefined : LINEAR_AUTHENTICATION_ERROR
      )
  }
}

export async function getWorkspaceTokenProtection(
  workspaceId: string
): Promise<SecretAtRestProtection | null> {
  return readCredentialFileProtection(getWorkspaceTokenPath(workspaceId))
}

export async function clearTokenFile(workspaceId: string): Promise<void> {
  return inCredentialFileOrder(`${getWorkspaceTokenPath(workspaceId)}.mutation`, async () => {
    await clearWorkspaceLogin(workspaceId)
    workspaceTokenFileCache.forget(workspaceId)
    try {
      await unlink(getWorkspaceTokenPath(workspaceId))
    } catch {
      // Token cleanup is best-effort when storage is absent or unavailable.
    }
  })
}

export async function clearToken(workspaceId?: string): Promise<void> {
  return inWorkspaceRegistryOrder(() => clearStoredToken(workspaceId))
}

async function clearStoredToken(workspaceId?: string): Promise<void> {
  if (!workspaceId) {
    const state = await getWorkspaceState()
    for (const workspace of state.workspaces) {
      await clearTokenFile(workspace.id)
    }
    resetCredentialCaches()
    resetWorkspaceFileCacheToEmpty()
    await clearLegacyViewerOnDisk()
    resetLegacyViewerCache()
    await writeWorkspaceFile(emptyWorkspaceFile())
    return
  }

  if (workspaceId === LEGACY_WORKSPACE_ID) {
    await clearTokenFile(workspaceId)
    await clearLegacyViewerOnDisk()
    resetLegacyViewerCache()
    return
  }

  // Read first: a disconnect that fails here has removed nothing.
  const file = await getWorkspaceFile()
  await clearTokenFile(workspaceId)
  const workspaces = file.workspaces.filter((workspace) => workspace.id !== workspaceId)
  const activeWorkspaceId =
    file.activeWorkspaceId === workspaceId ? (workspaces[0]?.id ?? null) : file.activeWorkspaceId
  const selectedWorkspaceId =
    file.selectedWorkspaceId === workspaceId ? activeWorkspaceId : file.selectedWorkspaceId
  await writeWorkspaceFile({
    version: 1,
    activeWorkspaceId,
    selectedWorkspaceId,
    workspaces
  })
}

/** Saves what a passed test of `savedAs` learned, and files its key under its workspace; false when the
 *  person disconnected or replaced it while Linear was asked. `apiKey`: none for a login. */
export async function saveTestedConnection(
  savedAs: string,
  workspace: LinearWorkspace,
  apiKey: string | undefined
): Promise<boolean> {
  return inWorkspaceRegistryOrder(async (upsert) => {
    if (apiKey === undefined) {
      if ((await usesApiKey(savedAs)) || !(await workspaceLoginFileCache.has(savedAs))) {
        return false
      }
      await upsert(workspace, { select: true })
      return true
    }
    if ((await loadToken({ force: true, workspaceId: savedAs })) !== apiKey) {
      return false
    }
    // A test never replaces another key the workspace has by now: both stay.
    const kept = await loadToken({ force: true, workspaceId: workspace.id })
    if (kept && kept !== apiKey) {
      return true
    }
    await saveWorkspaceKey(upsert, workspace, apiKey)
    if (savedAs === LEGACY_WORKSPACE_ID) {
      await clearTokenFile(LEGACY_WORKSPACE_ID)
      await clearLegacyViewerOnDisk()
      forgetLegacyViewer()
    }
    return true
  })
}
