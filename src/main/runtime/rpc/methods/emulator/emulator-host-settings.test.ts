import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { EMULATOR_HOST_SETTINGS_METHODS } from './emulator-host-settings'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
it('persists concurrent audience edits on the selected host and refuses non-desktop writers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-device-access-'))
  try {
    const dataFile = join(dir, 'state.json')
    const store = createSqliteTestStore(Store, { dataFile })
    const rpc = new RpcDispatcher({
      runtime: new OrcaRuntimeService(store),
      methods: EMULATOR_HOST_SETTINGS_METHODS
    })
    const change = (device: string, options: Parameters<typeof rpc.dispatch>[1]) =>
      rpc.dispatch(
        {
          id: device,
          method: 'emulator.setDeviceAudience',
          authToken: 'test',
          params: { device, rule: { mode: 'hidden' } }
        },
        options
      )
    const paired = {
      callerScope: { kind: 'runtime-paired' as const, grants: [] },
      pairedDeviceId: 'desktop',
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
    }
    expect((await change('unapproved', { ...paired, clientCapabilities: [] })).ok).toBe(false)
    expect(
      (
        await change('browser', {
          ...paired,
          callerScope: { ...paired.callerScope, browser: true }
        })
      ).ok
    ).toBe(false)
    const responses = await Promise.all([change('pixel', paired), change('ipad', paired)])
    expect(responses.map((r) => r.ok)).toEqual([true, true])
    expect(readPersistedState(dataFile).settings.androidProjectDevices).toEqual({
      pixel: { mode: 'hidden' },
      ipad: { mode: 'hidden' }
    })
  } finally {
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  }
})
