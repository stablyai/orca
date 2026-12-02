// A phone's first exposure must be on disk before the projection reaches the phone; a crash in the
// debounce window would otherwise forget that the phone may hold a draft for the workspace.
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

  it('leaves a routine selection to the debounced save', () => {
    const store = createStore()
    store.flush()
    store.setMobileClientTabSelections(exposure)
    expect(persistedSelections()).toBeUndefined()
  })

  it('writes a durable exposure before returning', () => {
    const store = createStore()
    store.flush()
    store.setMobileClientTabSelections(exposure, { durable: true })
    expect(persistedSelections()).toEqual(exposure)
  })
})
