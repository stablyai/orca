import { expect, it } from 'vitest'
import {
  capturePersistedUIWriteBaseline,
  diffPersistedUIWriteFields,
  persistedUIWriteFieldsToWireUpdate
} from './persisted-ui-write-baseline'
import { createUIStore, makePersistedUI } from './ui-slice-test-harness'

it('keeps the latest quota selection when an earlier write is broadcast', () => {
  const store = createUIStore()
  store.getState().hydratePersistedUI(makePersistedUI({ usageQuotaWindow: 'auto' }), 'startup')
  store.getState().setUsageQuotaWindow('weekly')
  const sentAtGeneration = store.getState().persistedUIWriteBaselineGeneration
  store.getState().notePersistedUIWriteStarted(['usageQuotaWindow'])

  store.getState().setUsageQuotaWindow('auto')
  store.getState().hydratePersistedUI(makePersistedUI({ usageQuotaWindow: 'weekly' }))
  store
    .getState()
    .notePersistedUIWriteSettled(
      ['usageQuotaWindow'],
      { usageQuotaWindow: 'weekly' },
      { sentAtGeneration }
    )

  const state = store.getState()
  const baseline = state.persistedUIWriteBaseline
  if (!baseline) {
    throw new Error('Expected the persisted UI baseline after hydration')
  }
  expect(state.usageQuotaWindow).toBe('auto')
  expect(
    persistedUIWriteFieldsToWireUpdate(
      diffPersistedUIWriteFields(capturePersistedUIWriteBaseline(state), baseline)
    )
  ).toEqual({ usageQuotaWindow: 'auto' })
})
