import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { credentialFileExists } from '../../credentials/credential-file-io'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  writeCredentialFileAtomic
} from '../../credentials/integration-credential-file'
import {
  LEGACY_WORKSPACE_ID,
  ensureOrcaDir,
  ensureWorkspaceTokenDir,
  getLegacySharedOrcaDir,
  getLegacyViewerPath,
  getLinearCredentialRootDir,
  getWorkspaceFilePath,
  getWorkspaceLoginPath,
  getWorkspaceTokenPath
} from './linear-credential-paths'
import { normalizeWorkspace, type LinearWorkspaceFile } from './linear-workspace-record'
import type { LinearWorkspace } from '../../../shared/linear/workspace-types'

const MIGRATION_MARKER_FILENAME = '.legacy-shared-migrated'
const migrationByRoot = new Map<string, Promise<void>>()

export function resetLegacySharedLinearMigrationForTests(): void {
  migrationByRoot.clear()
}

function getMigrationMarkerPath(): string {
  return join(getLinearCredentialRootDir(), MIGRATION_MARKER_FILENAME)
}

type LegacyReadResult =
  | { status: 'ok'; raw: Buffer }
  | { status: 'skip' }
  | { status: 'transient-error' }

/**
 * Copy decryptable Linear credentials from the legacy shared ~/.orca directory into this
 * instance's isolated credential directory. Files sealed by another instance are skipped
 * so they never cause spurious decryption failures here, and legacy files are left intact
 * so their owning instance can still migrate them.
 */
export function ensureLegacySharedLinearMigrated(): Promise<void> {
  const rootDir = getLinearCredentialRootDir()
  const existing = migrationByRoot.get(rootDir)
  if (existing) {
    return existing
  }
  const run = migrateFromLegacySharedDir()
    .then((complete) => {
      if (!complete) {
        migrationByRoot.delete(rootDir)
      }
    })
    .catch((error) => {
      migrationByRoot.delete(rootDir)
      console.warn('[linear] legacy shared credential migration failed; will retry:', error)
    })
  migrationByRoot.set(rootDir, run)
  return run
}

async function readDecryptableFile(path: string): Promise<LegacyReadResult> {
  if (!(await credentialFileExists(path))) {
    return { status: 'skip' }
  }
  let raw: Buffer
  try {
    raw = await readFile(path)
  } catch (error) {
    console.warn('[linear] unable to read legacy credential file during migration:', error)
    return { status: 'transient-error' }
  }
  try {
    const token = readStoredCredentialToken('Linear', raw)
    return token ? { status: 'ok', raw } : { status: 'skip' }
  } catch (error) {
    if (error instanceof CredentialDecryptionError) {
      return { status: 'skip' }
    }
    console.warn('[linear] unexpected error reading legacy credential during migration:', error)
    return { status: 'transient-error' }
  }
}

async function migrateFromLegacySharedDir(): Promise<boolean> {
  const markerPath = getMigrationMarkerPath()
  if (await credentialFileExists(markerPath)) {
    return true
  }

  const targetWorkspaceFilePath = getWorkspaceFilePath()
  const targetLegacyTokenPath = getWorkspaceTokenPath(LEGACY_WORKSPACE_ID)
  const sharedDir = getLegacySharedOrcaDir()
  const legacyWorkspacesPath = join(sharedDir, 'linear-workspaces.json')
  const legacyTokensDir = join(sharedDir, 'linear-tokens')
  const legacySingleTokenPath = join(sharedDir, 'linear-token.enc')
  const legacyViewerPath = join(sharedDir, 'linear-viewer.json')

  const hasLegacySource =
    (await credentialFileExists(legacyWorkspacesPath)) ||
    (await credentialFileExists(legacySingleTokenPath))
  if (!hasLegacySource) {
    return true
  }

  let complete = true
  if (!(await credentialFileExists(targetWorkspaceFilePath))) {
    const workspacesComplete = await migrateWorkspacesRegistry(
      legacyWorkspacesPath,
      legacyTokensDir,
      targetWorkspaceFilePath
    )
    complete = complete && workspacesComplete
  }
  if (!(await credentialFileExists(targetLegacyTokenPath))) {
    const singleTokenComplete = await migrateLegacySingleToken(
      legacySingleTokenPath,
      legacyViewerPath,
      targetLegacyTokenPath
    )
    complete = complete && singleTokenComplete
  }

  if (!complete) {
    return false
  }

  await ensureOrcaDir()
  await writeCredentialFileAtomic(markerPath, Buffer.from('1\n', 'utf-8'))
  return true
}

async function migrateWorkspacesRegistry(
  legacyWorkspacesPath: string,
  legacyTokensDir: string,
  targetWorkspaceFilePath: string
): Promise<boolean> {
  if (!(await credentialFileExists(legacyWorkspacesPath))) {
    return true
  }
  let rawText: string
  try {
    rawText = await readFile(legacyWorkspacesPath, 'utf-8')
  } catch (error) {
    console.warn('[linear] unable to read legacy workspaces file during migration:', error)
    return false
  }
  let parsed: Record<string, unknown>
  try {
    const rawJson: unknown = JSON.parse(rawText)
    if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
      return true
    }
    parsed = Object.fromEntries(Object.entries(rawJson))
  } catch {
    return true
  }
  const candidates = Array.isArray(parsed.workspaces)
    ? parsed.workspaces
        .map((workspace) => normalizeWorkspace(workspace))
        .filter((workspace): workspace is LinearWorkspace => workspace !== null)
    : []
  if (candidates.length === 0) {
    return true
  }

  let hadTransientError = false
  const migratedWorkspaces: LinearWorkspace[] = []
  for (const workspace of candidates) {
    const encodedId = Buffer.from(workspace.id).toString('base64url')
    const tokenResult = await readDecryptableFile(join(legacyTokensDir, `${encodedId}.enc`))
    const loginResult = await readDecryptableFile(join(legacyTokensDir, `${encodedId}.login.enc`))
    if (tokenResult.status === 'transient-error' || loginResult.status === 'transient-error') {
      hadTransientError = true
    }
    const tokenRaw = tokenResult.status === 'ok' ? tokenResult.raw : null
    const loginRaw = loginResult.status === 'ok' ? loginResult.raw : null
    if (!tokenRaw && !loginRaw) {
      continue
    }
    await ensureOrcaDir()
    await ensureWorkspaceTokenDir()
    const targetTokenPath = getWorkspaceTokenPath(workspace.id)
    if (tokenRaw && !(await credentialFileExists(targetTokenPath))) {
      await writeCredentialFileAtomic(targetTokenPath, tokenRaw)
    }
    const targetLoginPath = getWorkspaceLoginPath(workspace.id)
    if (loginRaw && !(await credentialFileExists(targetLoginPath))) {
      await writeCredentialFileAtomic(targetLoginPath, loginRaw)
    }
    migratedWorkspaces.push(workspace)
  }

  if (migratedWorkspaces.length === 0) {
    return !hadTransientError
  }

  const activeWorkspaceId =
    typeof parsed.activeWorkspaceId === 'string' &&
    migratedWorkspaces.some((workspace) => workspace.id === parsed.activeWorkspaceId)
      ? parsed.activeWorkspaceId
      : migratedWorkspaces[0].id
  const selectedWorkspaceId =
    parsed.selectedWorkspaceId === 'all' ||
    (typeof parsed.selectedWorkspaceId === 'string' &&
      migratedWorkspaces.some((workspace) => workspace.id === parsed.selectedWorkspaceId))
      ? parsed.selectedWorkspaceId
      : activeWorkspaceId

  const next: LinearWorkspaceFile = {
    version: 1,
    activeWorkspaceId,
    selectedWorkspaceId,
    workspaces: migratedWorkspaces
  }
  await writeCredentialFileAtomic(
    targetWorkspaceFilePath,
    Buffer.from(JSON.stringify(next, null, 2), 'utf-8')
  )
  return !hadTransientError
}

async function migrateLegacySingleToken(
  legacySingleTokenPath: string,
  legacyViewerPath: string,
  targetLegacyTokenPath: string
): Promise<boolean> {
  const tokenResult = await readDecryptableFile(legacySingleTokenPath)
  if (tokenResult.status === 'transient-error') {
    return false
  }
  if (tokenResult.status !== 'ok') {
    return true
  }
  await ensureOrcaDir()
  await writeCredentialFileAtomic(targetLegacyTokenPath, tokenResult.raw)
  if (await credentialFileExists(legacyViewerPath)) {
    try {
      const viewerRaw = await readFile(legacyViewerPath, 'utf-8')
      await writeCredentialFileAtomic(getLegacyViewerPath(), Buffer.from(viewerRaw, 'utf-8'))
    } catch {
      // Best-effort viewer metadata copy; token still works without it.
    }
  }
  return true
}
