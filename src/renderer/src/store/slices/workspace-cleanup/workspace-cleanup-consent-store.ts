import type { AppState } from '../../types'

export const unverifiedRemovalConsentByStore = new WeakMap<() => AppState, Map<string, string>>()
