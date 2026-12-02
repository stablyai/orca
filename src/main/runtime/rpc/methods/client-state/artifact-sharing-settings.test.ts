import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ArtifactCloudService } from '../../../../artifacts/artifact-cloud-service'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import type { RpcCallerScope } from '../../callers/rpc-caller-scope'
import { CLIENT_UI_METHODS } from './client-ui'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

it('persists the publishing grant from a paired runtime only on a host with the service', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-artifact-sharing-'))
  try {
    const dataFile = join(directory, 'state.json')
    const store = createSqliteTestStore(Store, { dataFile, initializeHomeWorkspace: false })
    store.updateSettings({ artifactSharingEnabled: false })
    const runtime = new OrcaRuntimeService(store)
    function call(callerScope: RpcCallerScope, method: string, params?: unknown) {
      const dispatcher = new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS, callerScope })
      return dispatcher.dispatch({ id: 'settings', authToken: 'test', method, params })
    }
    const paired: RpcCallerScope = { kind: 'runtime-paired', grants: [] }
    const patch = { artifactSharingEnabled: true }

    await expect(call(paired, 'settings.update', patch)).resolves.toMatchObject({
      ok: false,
      error: { code: 'sharing_unavailable_on_host' }
    })
    runtime.setArtifactService(
      new ArtifactCloudService(directory, () => store.getSettings().artifactSharingEnabled === true)
    )
    await expect(call({ kind: 'mobile' }, 'settings.update', patch)).resolves.toMatchObject({
      ok: false
    })
    await expect(call(paired, 'settings.get')).resolves.toMatchObject({
      ok: true,
      result: { settings: { artifactSharingEnabled: false, artifactSharingBlockedByTeam: false } }
    })
    await expect(call(paired, 'settings.update', patch)).resolves.toMatchObject({
      ok: true,
      result: { settings: { artifactSharingEnabled: true } }
    })
    store.flushOrThrow()
    expect(readPersistedState(dataFile).settings.artifactSharingEnabled).toBe(true)
  } finally {
    await closeTestStores()
    rmSync(directory, { recursive: true, force: true })
  }
})
