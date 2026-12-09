import type { Repo } from '../../../../../shared/repository/repo-types'
import type { HostScopedRepoKey } from '../../../../../shared/repository/repo-host-identity'
import type { SetupScriptPromptState } from './setup-script-prompt-render-state'
import { SETUP_PROMPT_REVISIT_REVALIDATION_INTERVAL_MS } from './useSetupScriptPromptRevalidation'

export const SETUP_PROMPT_INSPECTION_CACHE_TTL_MS = SETUP_PROMPT_REVISIT_REVALIDATION_INTERVAL_MS
const MAX_SETUP_PROMPT_INSPECTION_CACHE_ENTRIES = 128

type CacheEntry = {
  fingerprint: string
  state: SetupScriptPromptState
  cachedAt: number
}

const inspectionCache = new Map<HostScopedRepoKey, CacheEntry>()

export function getSetupScriptPromptRepoFingerprint(repo: Repo): string {
  const localSetup = repo.hookSettings?.scripts?.setup?.trim() ?? ''
  const sourcePolicy = repo.hookSettings?.commandSourcePolicy ?? ''
  return `${repo.path}\0${repo.kind ?? ''}\0${sourcePolicy}\0${localSetup}`
}

export function readCachedSetupScriptPromptState(
  repoHostIdentity: HostScopedRepoKey,
  fingerprint: string,
  now: number = Date.now()
): SetupScriptPromptState | null {
  const entry = inspectionCache.get(repoHostIdentity)
  if (!entry) {
    return null
  }
  if (entry.fingerprint !== fingerprint) {
    inspectionCache.delete(repoHostIdentity)
    return null
  }
  const ttlMs =
    entry.state.status === 'forbidden'
      ? Number.POSITIVE_INFINITY
      : SETUP_PROMPT_INSPECTION_CACHE_TTL_MS
  if (now - entry.cachedAt >= ttlMs) {
    inspectionCache.delete(repoHostIdentity)
    return null
  }
  inspectionCache.delete(repoHostIdentity)
  inspectionCache.set(repoHostIdentity, entry)
  return entry.state
}

export function writeCachedSetupScriptPromptState(
  repoHostIdentity: HostScopedRepoKey,
  fingerprint: string,
  state: SetupScriptPromptState,
  now: number = Date.now()
): void {
  inspectionCache.delete(repoHostIdentity)
  inspectionCache.set(repoHostIdentity, { fingerprint, state, cachedAt: now })
  if (inspectionCache.size > MAX_SETUP_PROMPT_INSPECTION_CACHE_ENTRIES) {
    const oldestKey = inspectionCache.keys().next().value
    if (oldestKey !== undefined) {
      inspectionCache.delete(oldestKey)
    }
  }
}

export function invalidateCachedSetupScriptPromptState(repoHostIdentity: HostScopedRepoKey): void {
  inspectionCache.delete(repoHostIdentity)
}

export function clearSetupScriptPromptInspectionCache(): void {
  inspectionCache.clear()
}
