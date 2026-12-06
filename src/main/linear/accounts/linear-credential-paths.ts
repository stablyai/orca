import { credentialFileExists } from '../../credentials/credential-file-io'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const LEGACY_WORKSPACE_ID = 'legacy'

export function getLegacySharedOrcaDir(): string {
  return join(homedir(), '.orca')
}

// Isolate per userData so prod, dev, worktree instances, and orcad never overwrite each other's sealed keys.
export function getLinearCredentialRootDir(): string {
  const userDataPath = process.env.ORCA_USER_DATA_PATH?.trim()
  if (userDataPath) {
    return join(userDataPath, 'linear')
  }
  return join(getLegacySharedOrcaDir(), 'linear')
}

function getLegacyTokenPath(): string {
  return join(getLinearCredentialRootDir(), 'linear-token.enc')
}

export function getLegacyViewerPath(): string {
  return join(getLinearCredentialRootDir(), 'linear-viewer.json')
}

export function getWorkspaceFilePath(): string {
  return join(getLinearCredentialRootDir(), 'linear-workspaces.json')
}

export function getWorkspaceTokenDir(): string {
  return join(getLinearCredentialRootDir(), 'linear-tokens')
}

export function getWorkspaceTokenPath(workspaceId: string): string {
  if (workspaceId === LEGACY_WORKSPACE_ID) {
    return getLegacyTokenPath()
  }
  return join(getWorkspaceTokenDir(), `${Buffer.from(workspaceId).toString('base64url')}.enc`)
}

// The login Connect Linear hands this Mac, next to the workspace's API key.
export function getWorkspaceLoginPath(workspaceId: string): string {
  return join(getWorkspaceTokenDir(), `${Buffer.from(workspaceId).toString('base64url')}.login.enc`)
}

export async function ensureOrcaDir(): Promise<void> {
  const dir = getLinearCredentialRootDir()
  if (!(await credentialFileExists(dir))) {
    await mkdir(dir, { recursive: true })
  }
}

export async function ensureWorkspaceTokenDir(): Promise<void> {
  const dir = getWorkspaceTokenDir()
  if (!(await credentialFileExists(dir))) {
    await mkdir(dir, { recursive: true })
  }
}
