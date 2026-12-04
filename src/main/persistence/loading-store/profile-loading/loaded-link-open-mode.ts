import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { NEW_PROFILE_LINK_SEED } from './new-profile-cohort-seeds'

/** A stored mode wins; otherwise new profiles get the seed and existing ones keep today's terminal behavior. */
export function mapLinkOpenMode(
  state: PersistedState,
  existingProfile: boolean,
  markSave: () => void
): PersistedState {
  const saved: Record<string, unknown> = isRecord(state.settings) ? state.settings : {}
  if (saved.httpLinkClickBehavior === 'ask' || saved.httpLinkClickBehavior === 'open') {
    return state
  }
  markSave()
  if (!existingProfile) {
    return { ...state, settings: { ...state.settings, ...NEW_PROFILE_LINK_SEED } }
  }
  // Mirrors terminalLinkClickBehaviorFor on raw fields: only the Actions popover meant "ask".
  const asks =
    saved.terminalLinkClickBehavior !== 'open' &&
    saved.terminalLinkClickBehavior !== 'none' &&
    saved.terminalLinkActionPopoverEnabled !== false
  return {
    ...state,
    settings: { ...state.settings, httpLinkClickBehavior: asks ? 'ask' : 'open' }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
