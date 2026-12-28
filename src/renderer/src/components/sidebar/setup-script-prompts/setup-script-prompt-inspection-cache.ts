import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { HostScopedRepoKey } from '../../../../../shared/repository/repo-host-identity'
import type { SetupScriptPromptState } from './setup-script-prompt-render-state'

export const SETUP_PROMPT_INSPECTION_CACHE_TTL_MS = 30_000
export const MAX_SETUP_PROMPT_INSPECTION_CACHE_ENTRIES = 128

type CacheEntry = {
  fingerprint: string
  state: SetupScriptPromptState
  cachedAt: number
}

const inspectionCache = new Map<HostScopedRepoKey, CacheEntry>()
let lastSeenSettings: GlobalSettings | null | undefined

export function syncSetupScriptPromptCacheSettings(settings: GlobalSettings | null): boolean {
  const changed = lastSeenSettings !== undefined && lastSeenSettings !== settings
  lastSeenSettings = settings
  if (changed) {
    inspectionCache.clear()
  }
  return changed
}

export function getSetupScriptPromptRepoFingerprint(
  repo: Repo,
  connectionGeneration: number = 0
): string {
  const localSetup = repo.hookSettings?.scripts?.setup?.trim() ?? ''
  const sourcePolicy = repo.hookSettings?.commandSourcePolicy ?? ''
  return `${repo.path}\0${repo.kind ?? ''}\0${repo.connectionId ?? ''}\0${connectionGeneration}\0${sourcePolicy}\0${localSetup}`
}

export function isCacheableSetupScriptPromptState(state: SetupScriptPromptState): boolean {
  return state.status === 'ok' || state.status === 'forbidden'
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
  if (now - entry.cachedAt >= SETUP_PROMPT_INSPECTION_CACHE_TTL_MS) {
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
  if (!isCacheableSetupScriptPromptState(state)) {
    inspectionCache.delete(repoHostIdentity)
    return
  }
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
  lastSeenSettings = undefined
}
