import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { SkillCloudService } from '../../../../skills/cloud/skill-cloud-package-service'
import { RpcDispatcher } from '../../dispatcher'
import { OWNER_RPC_CALLER_SCOPE, type RpcCallerScope } from '../../callers/rpc-caller-scope'
import { CLIENT_UI_METHODS } from './client-ui'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-host-setting-writers-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

it('lets only a paired desktop app change the settings that limit agents', async () => {
  const dataFile = join(directory, 'state.json')
  const store = createSqliteTestStore(Store, { dataFile })
  const runtime = new OrcaRuntimeService(store)
  const update = (callerScope: RpcCallerScope, params: unknown) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS, callerScope }).dispatch({
      id: 'settings',
      authToken: 'test',
      method: 'settings.update',
      params
    })
  const persisted = () => {
    store.flushOrThrow()
    const {
      agentSkillSharingEnabled,
      nestedWorkerMaxDepth,
      orchestrationWorkerAutoReleaseEnabled
    } = readPersistedState(dataFile).settings
    return { agentSkillSharingEnabled, nestedWorkerMaxDepth, orchestrationWorkerAutoReleaseEnabled }
  }
  const before = {
    agentSkillSharingEnabled: false,
    nestedWorkerMaxDepth: 4,
    orchestrationWorkerAutoReleaseEnabled: true
  }
  const patches = [
    { agentSkillSharingEnabled: true },
    { nestedWorkerMaxDepth: 9 },
    { orchestrationWorkerAutoReleaseEnabled: false }
  ]
  expect(persisted()).toEqual(before)

  const refused: RpcCallerScope[] = [
    OWNER_RPC_CALLER_SCOPE,
    { kind: 'mobile' },
    { kind: 'runtime-paired', grants: [], browser: true }
  ]
  for (const callerScope of refused) {
    for (const patch of patches) {
      await expect(update(callerScope, patch)).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid_argument' }
      })
    }
  }
  expect(persisted()).toEqual(before)

  const pairedDesktop: RpcCallerScope = { kind: 'runtime-paired', grants: [] }
  // A host with no skills service has no switch to turn.
  await expect(update(pairedDesktop, patches[0])).resolves.toMatchObject({
    ok: false,
    error: { code: 'sharing_unavailable_on_host' }
  })
  expect(runtime.getClientSettings().hostSettingWrites).not.toContain('agentSkillSharingEnabled')
  runtime.setSkillCloudService(new SkillCloudService(directory))
  for (const patch of patches) {
    await expect(update(pairedDesktop, patch)).resolves.toMatchObject({
      ok: true,
      result: {
        settings: { ...patch, hostSettingWrites: expect.arrayContaining(Object.keys(patch)) }
      }
    })
  }
  expect(persisted()).toEqual({
    agentSkillSharingEnabled: true,
    nestedWorkerMaxDepth: 9,
    orchestrationWorkerAutoReleaseEnabled: false
  })
})
