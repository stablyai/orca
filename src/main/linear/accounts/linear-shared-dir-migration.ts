import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { credentialFileExists } from '../../credentials/credential-file-io'
import {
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

const migrationByRoot = new Map<string, Promise<void>>()

export function resetLegacySharedLinearMigrationForTests(): void {
  migrationByRoot.clear()
}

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
  const run = migrateFromLegacySharedDir().catch((error) => {
    migrationByRoot.delete(rootDir)
    throw error
  })
  migrationByRoot.set(rootDir, run)
  return run
}

async function readDecryptableFile(path: string): Promise<Buffer | null> {
  if (!(await credentialFileExists(path))) {
    return null
  }
  try {
    const raw = await readFile(path)
    const token = readStoredCredentialToken('Linear', raw)
    return token ? raw : null
  } catch {
    return null
  }
}

async function migrateFromLegacySharedDir(): Promise<void> {
  const targetWorkspaceFilePath = getWorkspaceFilePath()
  const targetLegacyTokenPath = getWorkspaceTokenPath(LEGACY_WORKSPACE_ID)
  if (
    (await credentialFileExists(targetWorkspaceFilePath)) ||
    (await credentialFileExists(targetLegacyTokenPath))
  ) {
    return
  }

  const sharedDir = getLegacySharedOrcaDir()
  const legacyWorkspacesPath = join(sharedDir, 'linear-workspaces.json')
  const legacyTokensDir = join(sharedDir, 'linear-tokens')
  const legacySingleTokenPath = join(sharedDir, 'linear-token.enc')
  const legacyViewerPath = join(sharedDir, 'linear-viewer.json')

  await migrateWorkspacesRegistry(legacyWorkspacesPath, legacyTokensDir, targetWorkspaceFilePath)
  await migrateLegacySingleToken(legacySingleTokenPath, legacyViewerPath, targetLegacyTokenPath)
}

async function migrateWorkspacesRegistry(
  legacyWorkspacesPath: string,
  legacyTokensDir: string,
  targetWorkspaceFilePath: string
): Promise<void> {
  if (!(await credentialFileExists(legacyWorkspacesPath))) {
    return
  }
  let parsed: Record<string, unknown>
  try {
    const rawJson: unknown = JSON.parse(await readFile(legacyWorkspacesPath, 'utf-8'))
    if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
      return
    }
    parsed = Object.fromEntries(Object.entries(rawJson))
  } catch {
    return
  }
  const candidates = Array.isArray(parsed.workspaces)
    ? parsed.workspaces
        .map((workspace) => normalizeWorkspace(workspace))
        .filter((workspace): workspace is LinearWorkspace => workspace !== null)
    : []
  if (candidates.length === 0) {
    return
  }

  const migratedWorkspaces: LinearWorkspace[] = []
  for (const workspace of candidates) {
    const encodedId = Buffer.from(workspace.id).toString('base64url')
    const tokenRaw = await readDecryptableFile(join(legacyTokensDir, `${encodedId}.enc`))
    const loginRaw = await readDecryptableFile(join(legacyTokensDir, `${encodedId}.login.enc`))
    if (!tokenRaw && !loginRaw) {
      continue
    }
    await ensureOrcaDir()
    await ensureWorkspaceTokenDir()
    if (tokenRaw) {
      await writeCredentialFileAtomic(getWorkspaceTokenPath(workspace.id), tokenRaw)
    }
    if (loginRaw) {
      await writeCredentialFileAtomic(getWorkspaceLoginPath(workspace.id), loginRaw)
    }
    migratedWorkspaces.push(workspace)
  }

  if (migratedWorkspaces.length === 0) {
    return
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
  await writeFile(targetWorkspaceFilePath, JSON.stringify(next, null, 2), {
    encoding: 'utf-8',
    mode: 0o600
  })
}

async function migrateLegacySingleToken(
  legacySingleTokenPath: string,
  legacyViewerPath: string,
  targetLegacyTokenPath: string
): Promise<void> {
  const tokenRaw = await readDecryptableFile(legacySingleTokenPath)
  if (!tokenRaw) {
    return
  }
  await ensureOrcaDir()
  await writeCredentialFileAtomic(targetLegacyTokenPath, tokenRaw)
  if (await credentialFileExists(legacyViewerPath)) {
    try {
      const viewerRaw = await readFile(legacyViewerPath, 'utf-8')
      await writeFile(getLegacyViewerPath(), viewerRaw, { encoding: 'utf-8', mode: 0o600 })
    } catch {
      // Best-effort viewer metadata copy; token still works without it.
    }
  }
}
