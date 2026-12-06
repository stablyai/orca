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
import type { LinearWorkspaceFile } from './linear-workspace-record'
import type { LinearWorkspace } from '../../../shared/linear/workspace-types'
import {
  readWorkspaceRegistryFile,
  readWorkspacesMigrationState,
  resolveRegistrySelection,
  writeWorkspacesMigrationState,
  type WorkspacesMigrationState
} from './linear-shared-dir-migration-state'

const MIGRATION_MARKER_FILENAME = '.legacy-shared-migrated'
const WORKSPACES_MIGRATION_MARKER_FILENAME = '.legacy-shared-workspaces-migrated'
const SINGLE_TOKEN_MIGRATION_MARKER_FILENAME = '.legacy-shared-single-token-migrated'
const migrationByRoot = new Map<string, Promise<void>>()

export function resetLegacySharedLinearMigrationForTests(): void {
  migrationByRoot.clear()
}

function getMigrationMarkerPath(filename = MIGRATION_MARKER_FILENAME): string {
  return join(getLinearCredentialRootDir(), filename)
}

async function writeMigrationMarker(markerPath: string): Promise<void> {
  await ensureOrcaDir()
  await writeCredentialFileAtomic(markerPath, Buffer.from('1\n', 'utf-8'))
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

  const workspacesMarkerPath = getMigrationMarkerPath(WORKSPACES_MIGRATION_MARKER_FILENAME)
  const singleTokenMarkerPath = getMigrationMarkerPath(SINGLE_TOKEN_MIGRATION_MARKER_FILENAME)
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

  const workspacesStateRead = await readWorkspacesMigrationState(workspacesMarkerPath)
  let workspacesComplete = false
  if (workspacesStateRead.status === 'ok') {
    workspacesComplete = workspacesStateRead.state.complete
      ? true
      : await migrateWorkspacesRegistry(
          legacyWorkspacesPath,
          legacyTokensDir,
          targetWorkspaceFilePath,
          workspacesMarkerPath,
          workspacesStateRead.state
        )
  }

  let singleTokenComplete = await credentialFileExists(singleTokenMarkerPath)
  if (!singleTokenComplete) {
    singleTokenComplete = (await credentialFileExists(targetLegacyTokenPath))
      ? true
      : await migrateLegacySingleToken(
          legacySingleTokenPath,
          legacyViewerPath,
          targetLegacyTokenPath
        )
    if (singleTokenComplete) {
      await writeMigrationMarker(singleTokenMarkerPath)
    }
  }

  if (!workspacesComplete || !singleTokenComplete) {
    return false
  }

  await writeMigrationMarker(markerPath)
  return true
}

async function migrateWorkspacesRegistry(
  legacyWorkspacesPath: string,
  legacyTokensDir: string,
  targetWorkspaceFilePath: string,
  workspacesMarkerPath: string,
  priorState: WorkspacesMigrationState
): Promise<boolean> {
  const legacyRead = await readWorkspaceRegistryFile(legacyWorkspacesPath, 'legacy')
  if (legacyRead.status === 'transient-error') {
    return false
  }
  if (legacyRead.status === 'absent' || legacyRead.registry.workspaces.length === 0) {
    await writeWorkspacesMigrationState(workspacesMarkerPath, {
      complete: true,
      migratedIds: priorState.migratedIds
    })
    return true
  }

  const existingRead = await readWorkspaceRegistryFile(targetWorkspaceFilePath, 'destination')
  if (existingRead.status === 'transient-error') {
    return false
  }
  const existing = existingRead.status === 'ok' ? existingRead.registry : null
  const existingIds = new Set(existing?.workspaces.map((workspace) => workspace.id) ?? [])
  const settledIds = new Set(priorState.migratedIds)

  let hadTransientError = false
  const newlyMigratedWorkspaces: LinearWorkspace[] = []
  for (const workspace of legacyRead.registry.workspaces) {
    if (settledIds.has(workspace.id)) {
      continue
    }
    const targetTokenPath = getWorkspaceTokenPath(workspace.id)
    const targetLoginPath = getWorkspaceLoginPath(workspace.id)
    const targetTokenExists = await credentialFileExists(targetTokenPath)
    const targetLoginExists = await credentialFileExists(targetLoginPath)
    const encodedId = Buffer.from(workspace.id).toString('base64url')
    const tokenResult = targetTokenExists
      ? ({ status: 'skip' } as const)
      : await readDecryptableFile(join(legacyTokensDir, `${encodedId}.enc`))
    const loginResult = targetLoginExists
      ? ({ status: 'skip' } as const)
      : await readDecryptableFile(join(legacyTokensDir, `${encodedId}.login.enc`))
    const workspaceTransientError =
      tokenResult.status === 'transient-error' || loginResult.status === 'transient-error'
    if (workspaceTransientError) {
      hadTransientError = true
    } else {
      settledIds.add(workspace.id)
    }
    const tokenRaw = tokenResult.status === 'ok' ? tokenResult.raw : null
    const loginRaw = loginResult.status === 'ok' ? loginResult.raw : null
    if (!targetTokenExists && !targetLoginExists && !tokenRaw && !loginRaw) {
      continue
    }
    if (tokenRaw || loginRaw) {
      await ensureOrcaDir()
      await ensureWorkspaceTokenDir()
    }
    if (tokenRaw && !targetTokenExists) {
      await writeCredentialFileAtomic(targetTokenPath, tokenRaw)
    }
    if (loginRaw && !targetLoginExists) {
      await writeCredentialFileAtomic(targetLoginPath, loginRaw)
    }
    if (!existingIds.has(workspace.id)) {
      newlyMigratedWorkspaces.push(workspace)
    }
  }

  if (newlyMigratedWorkspaces.length > 0) {
    const mergedWorkspaces = [...(existing?.workspaces ?? []), ...newlyMigratedWorkspaces]
    const { activeWorkspaceId, selectedWorkspaceId } = resolveRegistrySelection(
      mergedWorkspaces,
      existing?.activeWorkspaceId ?? legacyRead.registry.activeWorkspaceId,
      existing?.selectedWorkspaceId ?? legacyRead.registry.selectedWorkspaceId
    )
    const next: LinearWorkspaceFile = {
      version: 1,
      activeWorkspaceId,
      selectedWorkspaceId,
      workspaces: mergedWorkspaces
    }
    await ensureOrcaDir()
    await writeCredentialFileAtomic(
      targetWorkspaceFilePath,
      Buffer.from(JSON.stringify(next, null, 2), 'utf-8')
    )
  }

  await writeWorkspacesMigrationState(workspacesMarkerPath, {
    complete: !hadTransientError,
    migratedIds: [...settledIds]
  })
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
