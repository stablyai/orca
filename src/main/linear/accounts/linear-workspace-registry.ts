import {
  credentialFileIsAbsent,
  inCredentialFileOrder,
  keepDamagedCredentialList,
  replaceCredentialMetadataFile
} from '../../credentials/credential-file-io'
// Keep account metadata readable without decrypting tokens or triggering keychain prompts.
import { readFile } from 'node:fs/promises'
import {
  LEGACY_WORKSPACE_ID,
  getWorkspaceFilePath,
  getWorkspaceLoginPath,
  getWorkspaceTokenPath
} from './linear-credential-paths'
import { getLegacyViewer } from './linear-legacy-viewer-store'
import {
  emptyWorkspaceFile,
  normalizeWorkspace,
  type LinearWorkspaceFile,
  type StoredLinearWorkspace
} from './linear-workspace-record'
import type { LinearWorkspace } from '#shared/linear/workspace-types'
import { createIntegrationStateFileCache } from '../../credentials/integration-state-file-cache'
import { createIntegrationTokenFileCache } from '../../credentials/integration-token-file-cache'
import { ensureOrcaUserDir } from '../../credentials/orca-user-directory'

export const workspaceTokenFileCache = createIntegrationTokenFileCache({
  service: 'Linear',
  filePath: getWorkspaceTokenPath
})
export const workspaceLoginFileCache = createIntegrationTokenFileCache({
  service: 'Linear',
  filePath: getWorkspaceLoginPath
})
const workspaceFileCache = createIntegrationStateFileCache({
  filePath: getWorkspaceFilePath,
  readFromDisk: readWorkspaceFileFromDisk
})

export function resetCredentialCaches(): void {
  workspaceTokenFileCache.clear()
  workspaceLoginFileCache.clear()
}

export function resetWorkspaceFileCacheToEmpty(): void {
  workspaceFileCache.invalidate()
}

async function readWorkspaceFileFromDisk(): Promise<LinearWorkspaceFile> {
  const path = getWorkspaceFilePath()
  if (await credentialFileIsAbsent(path)) {
    return emptyWorkspaceFile()
  }
  // Outside the try: a failed read taken for an empty list is cached, and the next save keeps it.
  return parseWorkspaceFile(await readFile(path, { encoding: 'utf-8' })).file
}

/** `whole` is false when the text held something this build could not read. */
function parseWorkspaceFile(raw: string): { file: LinearWorkspaceFile; whole: boolean } {
  try {
    const parsed = JSON.parse(raw) as Partial<LinearWorkspaceFile>
    const workspaces = Array.isArray(parsed.workspaces)
      ? parsed.workspaces
          .map((workspace) => normalizeWorkspace(workspace))
          .filter((workspace): workspace is StoredLinearWorkspace => workspace !== null)
      : []
    const activeWorkspaceId =
      typeof parsed.activeWorkspaceId === 'string' &&
      workspaces.some((workspace) => workspace.id === parsed.activeWorkspaceId)
        ? parsed.activeWorkspaceId
        : (workspaces[0]?.id ?? null)
    const selectedWorkspaceId =
      parsed.selectedWorkspaceId === 'all' ||
      (typeof parsed.selectedWorkspaceId === 'string' &&
        workspaces.some((workspace) => workspace.id === parsed.selectedWorkspaceId))
        ? parsed.selectedWorkspaceId
        : activeWorkspaceId

    return {
      file: { version: 1, activeWorkspaceId, selectedWorkspaceId, workspaces },
      whole: Array.isArray(parsed.workspaces) && workspaces.length === parsed.workspaces.length
    }
  } catch {
    return { file: emptyWorkspaceFile(), whole: false }
  }
}

export async function getWorkspaceFile(): Promise<LinearWorkspaceFile> {
  return inCredentialFileOrder(getWorkspaceFilePath(), () => workspaceFileCache.get())
}

export async function writeWorkspaceFile(file: LinearWorkspaceFile): Promise<void> {
  return inCredentialFileOrder(getWorkspaceFilePath(), async () => {
    await ensureOrcaUserDir()
    const persistedWorkspaces = file.workspaces.filter(
      (workspace) => workspace.id !== LEGACY_WORKSPACE_ID
    )
    const selectableIds = new Set(persistedWorkspaces.map((workspace) => workspace.id))
    if (await hasStoredToken(LEGACY_WORKSPACE_ID)) {
      selectableIds.add(LEGACY_WORKSPACE_ID)
    }
    const activeWorkspaceId =
      file.activeWorkspaceId && selectableIds.has(file.activeWorkspaceId)
        ? file.activeWorkspaceId
        : (persistedWorkspaces[0]?.id ??
          (selectableIds.has(LEGACY_WORKSPACE_ID) ? LEGACY_WORKSPACE_ID : null))
    const selectedWorkspaceId =
      file.selectedWorkspaceId === 'all'
        ? 'all'
        : file.selectedWorkspaceId && selectableIds.has(file.selectedWorkspaceId)
          ? file.selectedWorkspaceId
          : activeWorkspaceId

    const next: LinearWorkspaceFile = {
      version: 1,
      activeWorkspaceId,
      selectedWorkspaceId,
      workspaces: persistedWorkspaces
    }
    await replaceWorkspaceFile(next)
  })
}

let fileWrites = 0
/** Differs once a sign-in was added, removed or refused: what was read before may no longer hold. */
export const workspaceFileWrites = (): number => fileWrites

async function replaceWorkspaceFile(next: LinearWorkspaceFile): Promise<void> {
  await keepDamagedCredentialList(getWorkspaceFilePath(), (raw) => parseWorkspaceFile(raw).whole)
  await replaceCredentialMetadataFile(getWorkspaceFilePath(), JSON.stringify(next, null, 2))
  fileWrites += 1
  workspaceFileCache.invalidate()
}

const registryOrderKey = (): string => `${getWorkspaceFilePath()}.registry`

/** Saves whether Linear refused the workspace's API key; writes only when that changed. */
export async function saveApiKeyRefusal(
  workspaceId: string,
  isRefused: () => Promise<boolean>
): Promise<void> {
  // Compared in order too: an unwritten earlier verdict would make the file look up to date.
  await inCredentialFileOrder(registryOrderKey(), async () => {
    const apiKeyRefused: true | undefined = (await isRefused()) ? true : undefined
    const file = await getWorkspaceFile()
    const saved = file.workspaces.find((workspace) => workspace.id === workspaceId)
    if (!saved || saved.apiKeyRefused === apiKeyRefused) {
      return
    }
    const workspaces = file.workspaces.map((workspace) =>
      workspace === saved ? { ...saved, apiKeyRefused } : workspace
    )
    await inCredentialFileOrder(getWorkspaceFilePath(), () =>
      replaceWorkspaceFile({ ...file, workspaces })
    )
  })
}

export async function getLegacyWorkspace(): Promise<LinearWorkspace | null> {
  if (!(await hasStoredToken(LEGACY_WORKSPACE_ID))) {
    return null
  }
  const viewer = await getLegacyViewer()
  return {
    id: LEGACY_WORKSPACE_ID,
    organizationId: viewer?.organizationId ?? LEGACY_WORKSPACE_ID,
    organizationName: viewer?.organizationName ?? 'Saved Linear workspace',
    organizationUrlKey: viewer?.organizationUrlKey,
    displayName: viewer?.displayName ?? 'Linear API key',
    email: viewer?.email ?? null,
    isLegacy: true
  }
}

export async function getWorkspaceState(): Promise<LinearWorkspaceFile> {
  const file = await getWorkspaceFile()
  const legacyWorkspace = await getLegacyWorkspace()
  const presence = await Promise.all(
    file.workspaces.map((workspace) => hasStoredToken(workspace.id))
  )
  const workspaces = [
    ...(legacyWorkspace ? [legacyWorkspace] : []),
    ...file.workspaces.filter((_, index) => presence[index])
  ]
  return withListedSelection(file, workspaces)
}

/** The state left with only `workspaces`: a selection outside them moves to one that is listed. */
export function withListedSelection(
  file: LinearWorkspaceFile,
  workspaces: StoredLinearWorkspace[]
): LinearWorkspaceFile {
  const activeWorkspaceId =
    file.activeWorkspaceId &&
    workspaces.some((workspace) => workspace.id === file.activeWorkspaceId)
      ? file.activeWorkspaceId
      : (workspaces[0]?.id ?? null)
  const selectedWorkspaceId =
    file.selectedWorkspaceId === 'all'
      ? 'all'
      : file.selectedWorkspaceId &&
          workspaces.some((workspace) => workspace.id === file.selectedWorkspaceId)
        ? file.selectedWorkspaceId
        : activeWorkspaceId

  return {
    version: 1,
    activeWorkspaceId,
    selectedWorkspaceId,
    workspaces
  }
}

export async function hasStoredToken(workspaceId?: string): Promise<boolean> {
  if (!workspaceId) {
    return (await getWorkspaceState()).workspaces.length > 0
  }
  return (
    (await workspaceTokenFileCache.has(workspaceId)) ||
    (await workspaceLoginFileCache.has(workspaceId))
  )
}

/** Notes that Linear ended the login, or (`null`) forgets whose it was once the person signs out. Only a
 *  note: it never fails its caller, and a list that can't be read is left alone. */
export async function saveLoginEnd(workspaceId: string, ended: true | null): Promise<void> {
  await inCredentialFileOrder(registryOrderKey(), async () => {
    const file = await getWorkspaceFile()
    const saved = file.workspaces.find((workspace) => workspace.id === workspaceId)
    if (!saved) {
      return
    }
    const noted = ended
      ? { ...saved, loginEnded: true as const }
      : { ...saved, loginName: undefined, loginEnded: undefined }
    const workspaces = file.workspaces.map((workspace) => (workspace === saved ? noted : workspace))
    await inCredentialFileOrder(getWorkspaceFilePath(), () =>
      replaceWorkspaceFile({ ...file, workspaces })
    )
  }).catch((error: unknown) => {
    console.warn('[linear] noting the end of a login failed:', error)
  })
}

type UpsertOptions = {
  select?: boolean
  /** A workspace added in the background (Connect Linear's login) leaves the active one. */
  keepActive?: boolean
  /** Linear accepted this API key, so an earlier refusal no longer holds. */
  keyAccepted?: boolean
  /** The person signed in with a login, by name. */
  loginName?: string
}

async function upsertWorkspaceInOrder(
  workspace: LinearWorkspace,
  options: UpsertOptions = {}
): Promise<void> {
  const file = await getWorkspaceFile()
  const current = file.workspaces.find((entry) => entry.id === workspace.id)
  const credentialRevision = (current?.credentialRevision ?? 0) + 1
  // An older Orca kept a key's owner as displayName alone, which the login's next read replaces.
  const keyName =
    current?.keyName ??
    ((await workspaceTokenFileCache.has(workspace.id)) ? current?.displayName : undefined)
  const workspaceWithRevision = {
    ...workspace,
    credentialRevision,
    apiKeyRefused: options.keyAccepted ? undefined : current?.apiKeyRefused,
    keyName: options.keyAccepted ? workspace.displayName : keyName,
    loginName: options.loginName ?? current?.loginName,
    loginEnded: options.loginName === undefined ? current?.loginEnded : undefined
  }
  const withoutCurrent = file.workspaces.filter((entry) => entry.id !== workspace.id)
  const workspaces = [...withoutCurrent, workspaceWithRevision].sort((a, b) =>
    a.organizationName.localeCompare(b.organizationName)
  )
  const selectedWorkspaceId = options.select
    ? workspace.id
    : file.selectedWorkspaceId && file.selectedWorkspaceId !== LEGACY_WORKSPACE_ID
      ? file.selectedWorkspaceId
      : workspace.id
  await writeWorkspaceFile({
    version: 1,
    activeWorkspaceId: options.keepActive ? file.activeWorkspaceId : workspace.id,
    selectedWorkspaceId: options.keepActive ? file.selectedWorkspaceId : selectedWorkspaceId,
    workspaces
  })
}

export async function resolveWorkspaceId(workspaceId?: string | null): Promise<string | null> {
  if (workspaceId && workspaceId !== 'all') {
    return workspaceId
  }
  const state = await getWorkspaceState()
  if (
    state.selectedWorkspaceId &&
    state.selectedWorkspaceId !== 'all' &&
    state.workspaces.some((workspace) => workspace.id === state.selectedWorkspaceId)
  ) {
    return state.selectedWorkspaceId
  }
  if (
    state.activeWorkspaceId &&
    state.workspaces.some((workspace) => workspace.id === state.activeWorkspaceId)
  ) {
    return state.activeWorkspaceId
  }
  return state.workspaces[0]?.id ?? null
}

export function inWorkspaceRegistryOrder<T>(
  run: (upsert: typeof upsertWorkspaceInOrder) => Promise<T>
): Promise<T> {
  return inCredentialFileOrder(registryOrderKey(), () => run(upsertWorkspaceInOrder))
}
