import { afterEach, expect, it, vi } from 'vitest'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { createUIStore, makePersistedUI } from './ui-slice-test-harness'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('restores the groups left on Everywhere on the next launch, and only those', () => {
  const saved: Partial<PersistedUIState> = {}
  const set = vi.fn(async (patch: Partial<PersistedUIState>) => void Object.assign(saved, patch))
  vi.stubGlobal('window', { api: { ui: { set } } })

  const store = createUIStore()
  store.getState().setBotGroupItemsScope('local\u0000crew', 'all')
  store.getState().setBotGroupItemsScope('runtime:server\u0000crew', 'all')
  store.getState().setBotGroupItemsScope('local\u0000crew', 'group')

  const next = createUIStore()
  next.getState().hydratePersistedUI(makePersistedUI(saved))
  expect(next.getState().botGroupItemsEverywhere).toEqual(['runtime:server\u0000crew'])
})
