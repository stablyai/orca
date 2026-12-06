import { readFile } from 'node:fs/promises'
import { credentialFileExists } from '../../credentials/credential-file-io'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { ensureOrcaDir } from './linear-credential-paths'
import { normalizeWorkspace, type LinearWorkspaceFile } from './linear-workspace-record'
import type { LinearWorkspace } from '../../../shared/linear/workspace-types'

export type WorkspacesMigrationState = {
  complete: boolean
  migratedIds: string[]
}

export type RegistryReadResult =
  | { status: 'absent' }
  | { status: 'ok'; registry: LinearWorkspaceFile }
  | { status: 'transient-error' }

export function resolveRegistrySelection(
  workspaces: LinearWorkspace[],
  preferredActiveId: unknown,
  preferredSelectedId: unknown
): { activeWorkspaceId: string | null; selectedWorkspaceId: string | null } {
  const activeWorkspaceId =
    typeof preferredActiveId === 'string' &&
    workspaces.some((workspace) => workspace.id === preferredActiveId)
      ? preferredActiveId
      : (workspaces[0]?.id ?? null)
  const selectedWorkspaceId =
    preferredSelectedId === 'all' ||
    (typeof preferredSelectedId === 'string' &&
      workspaces.some((workspace) => workspace.id === preferredSelectedId))
      ? preferredSelectedId
      : activeWorkspaceId
  return { activeWorkspaceId, selectedWorkspaceId }
}

export async function readWorkspaceRegistryFile(
  path: string,
  label: string
): Promise<RegistryReadResult> {
  if (!(await credentialFileExists(path))) {
    return { status: 'absent' }
  }
  let rawText: string
  try {
    rawText = await readFile(path, 'utf-8')
  } catch (error) {
    console.warn(`[linear] unable to read ${label} workspaces file during migration:`, error)
    return { status: 'transient-error' }
  }
  try {
    const rawJson: unknown = JSON.parse(rawText)
    if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
      return { status: 'absent' }
    }
    const obj = Object.fromEntries(Object.entries(rawJson))
    const workspaces = Array.isArray(obj.workspaces)
      ? obj.workspaces
          .map((workspace) => normalizeWorkspace(workspace))
          .filter((workspace): workspace is LinearWorkspace => workspace !== null)
      : []
    const { activeWorkspaceId, selectedWorkspaceId } = resolveRegistrySelection(
      workspaces,
      obj.activeWorkspaceId,
      obj.selectedWorkspaceId
    )
    return {
      status: 'ok',
      registry: { version: 1, activeWorkspaceId, selectedWorkspaceId, workspaces }
    }
  } catch {
    return { status: 'absent' }
  }
}

export type WorkspacesMigrationStateReadResult =
  | { status: 'ok'; state: WorkspacesMigrationState }
  | { status: 'transient-error' }

export async function readWorkspacesMigrationState(
  path: string
): Promise<WorkspacesMigrationStateReadResult> {
  if (!(await credentialFileExists(path))) {
    return { status: 'ok', state: { complete: false, migratedIds: [] } }
  }
  let raw: string
  try {
    raw = (await readFile(path, 'utf-8')).trim()
  } catch (error) {
    console.warn('[linear] unable to read workspaces migration marker:', error)
    return { status: 'transient-error' }
  }
  try {
    if (raw === '1') {
      return { status: 'ok', state: { complete: true, migratedIds: [] } }
    }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { status: 'ok', state: { complete: false, migratedIds: [] } }
    }
    const obj = Object.fromEntries(Object.entries(parsed))
    const migratedIds = Array.isArray(obj.migratedIds)
      ? obj.migratedIds.filter((id): id is string => typeof id === 'string')
      : []
    return { status: 'ok', state: { complete: obj.complete === true, migratedIds } }
  } catch {
    return { status: 'ok', state: { complete: false, migratedIds: [] } }
  }
}

export async function writeWorkspacesMigrationState(
  path: string,
  state: WorkspacesMigrationState
): Promise<void> {
  await ensureOrcaDir()
  await writeCredentialFileAtomic(path, Buffer.from(JSON.stringify(state), 'utf-8'))
}
