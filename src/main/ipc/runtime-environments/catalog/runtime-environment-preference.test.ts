import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { getEnvironmentStorePath } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import type { Store } from '../../../persistence/loading-store/store'
import { notifyRuntimeEnvironmentRemoved } from './runtime-environment-removal-hooks'

const { listEnvironments } = vi.hoisted(() => ({ listEnvironments: vi.fn() }))

vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments
}))

import {
  readSettingsWithRuntimeEnvironmentPreference,
  watchRuntimeEnvironmentPreference
} from './runtime-environment-preference'

function settingsStore(): Pick<Store, 'getSettings' | 'updateSettings'> {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    activeRuntimeEnvironmentId: 'server-a',
    showMobileButton: false
  }
  return {
    getSettings: () => settings,
    updateSettings: (patch) => {
      settings = { ...settings, ...patch }
      return settings
    }
  }
}

describe('reading the settings under a registry lookup that fails', () => {
  it('returns the settings as they are when it fails, not the ones from before it', async () => {
    let failLookup!: (error: Error) => void
    listEnvironments.mockImplementation(
      () =>
        new Promise((_, reject) => {
          failLookup = reject
        })
    )
    const store = settingsStore()

    const read = readSettingsWithRuntimeEnvironmentPreference(store, '/user-data')
    // A change that lands while the lookup waits, as a menu toggle in another window does.
    store.updateSettings({ showMobileButton: true })
    failLookup(new Error('registry unavailable'))

    await expect(read).resolves.toMatchObject({ showMobileButton: true })
  })
})

it('forgets only the deleted server’s direct preference even if its ID is immediately reused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-direct-preference-'))
  const store = settingsStore()
  store.updateSettings({
    activeRuntimeEnvironmentId: null,
    pairedRuntimeDirectServerIds: ['a', 'b', 'c']
  })
  const save = (...ids: string[]) =>
    writeFileSync(
      getEnvironmentStorePath(root),
      JSON.stringify({ version: 1, environments: ids.map((id) => ({ id, kind: 'future' })) })
    )
  save('a', 'b', 'c')
  const stop = watchRuntimeEnvironmentPreference(store, root)
  try {
    save('b', 'c')
    notifyRuntimeEnvironmentRemoved('a')
    save('a', 'b', 'c')
    expect(store.getSettings().pairedRuntimeDirectServerIds).toEqual(['b', 'c'])

    // A CLI removal reaches the owner only through the registry.
    save('a', 'c')
    await vi.waitFor(() => expect(store.getSettings().pairedRuntimeDirectServerIds).toEqual(['c']))
  } finally {
    stop()
    await removeTempDirs([root])
  }
})
