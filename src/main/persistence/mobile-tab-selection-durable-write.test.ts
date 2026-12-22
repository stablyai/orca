import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  closeTestStores,
  createStore,
  readPersistedStateJson,
  testState
} from './persistence-test-harness'
import './persistence-session-fixtures'
import type { PersistedMobileClientTabSelections } from '../../shared/orca-profiles/persisted-state-types'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const exposure: PersistedMobileClientTabSelections = {
  phone: {
    'wt-1': {
      activeTabId: null,
      activeGroupId: null,
      activeTabIdByGroupId: {},
      exposedOnly: true
    }
  }
}

function persistedSelections(): unknown {
  const parsed: { mobileClientTabSelectionsByDeviceId?: unknown } =
    JSON.parse(readPersistedStateJson())
  return parsed.mobileClientTabSelectionsByDeviceId
}

describe('mobile tab selection writes', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-mobile-exposure-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it.each([
    ['leaves a routine selection to the debounced save', false, undefined],
    ['writes a durable exposure before returning', true, exposure]
  ])('%s', (_, durable, written) => {
    const store = createStore()
    store.flush()
    store.setMobileClientTabSelections(exposure, { durable })
    expect(persistedSelections()).toEqual(written)
  })
})
