import fsSync from 'node:fs'
import path from 'node:path'
import * as sandbox from '../../shared/agent-secrets/agent-secret-sandbox'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import { writePrivateSecretStoreFile } from '../credentials/project-secrets/project-secret-sealing'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

export const SHIELD_SETTINGS_FILE = path.join('cli-vault', 'shield-settings.json')
export const SHIELD_RUNTIME_PATHS_FILE = path.join('cli-vault', 'shield-runtime-paths.json')

export function shieldFilePath(relativePath: string): string | null {
  try {
    return path.join(getProfileUserDataPath(), relativePath)
  } catch {
    const envPath = process.env.ORCA_USER_DATA_PATH?.trim()
    return envPath ? path.join(path.resolve(envPath), relativePath) : null
  }
}

export const readMtimeSync = (filePath: string): number | null => {
  try {
    return fsSync.statSync(filePath, { throwIfNoEntry: false })?.mtimeMs ?? null
  } catch {
    return null
  }
}

export function normalizeCustomSubpaths(values: readonly unknown[]): string[] {
  const out = new Set<string>()
  for (const v of values) {
    if (typeof v === 'string' && sandbox.isSafeRelativeHomeSubpath(v.trim())) {
      out.add(v.trim())
    }
  }
  return [...out].sort()
}

export type RuntimePathsCacheState = {
  orcaVaultDirs: string[]
  customHomeSubpaths: string[]
  runtimePathsMtimeMs: number | null
  lastPersistedRuntimePathsJson: string | null
}

export function readRuntimePathsFromDiskSync(state: RuntimePathsCacheState): void {
  const filePath = shieldFilePath(SHIELD_RUNTIME_PATHS_FILE)
  if (!filePath) {
    return
  }
  const mtimeMs = readMtimeSync(filePath)
  if (mtimeMs === null) {
    state.runtimePathsMtimeMs = null
    state.lastPersistedRuntimePathsJson = null
    return
  }
  if (state.runtimePathsMtimeMs === mtimeMs) {
    return
  }
  try {
    const raw = fsSync.readFileSync(filePath, 'utf8')
    const rec = JSON.parse(raw) as Record<string, unknown> | null
    if (rec && typeof rec === 'object') {
      if (Array.isArray(rec.orcaVaultDirs)) {
        state.orcaVaultDirs = rec.orcaVaultDirs.filter(
          (v): v is string => typeof v === 'string' && v.trim().length > 0
        )
      }
      if (Array.isArray(rec.customHomeSubpaths)) {
        state.customHomeSubpaths = normalizeCustomSubpaths(rec.customHomeSubpaths)
      }
    }
    state.runtimePathsMtimeMs = mtimeMs
    state.lastPersistedRuntimePathsJson = raw
  } catch {
    // Optional cross-process cache; built-in defaults still apply.
  }
}

export async function persistRuntimePathsBestEffort(
  state: RuntimePathsCacheState,
  orcaVaultDirs: readonly string[],
  customHomeSubpaths: readonly string[],
  isCurrentGeneration: () => boolean
): Promise<void> {
  const filePath = shieldFilePath(SHIELD_RUNTIME_PATHS_FILE)
  if (!filePath) {
    return
  }
  const serialized = JSON.stringify({ orcaVaultDirs, customHomeSubpaths }, null, 2)
  try {
    await inCredentialFileOrder(filePath, async () => {
      const unchanged =
        readMtimeSync(filePath) !== null && serialized === state.lastPersistedRuntimePathsJson
      if (!isCurrentGeneration() || unchanged) {
        return
      }
      await writePrivateSecretStoreFile(filePath, serialized)
      state.lastPersistedRuntimePathsJson = serialized
      state.runtimePathsMtimeMs = readMtimeSync(filePath)
    })
  } catch {
    // Best-effort cross-process cache; never fail status checks.
  }
}
