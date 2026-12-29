import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { CLIENT_UI_METHODS } from '../../rpc/methods/client-state/client-ui'
import { structuredAgentSettingGates } from './structured-agent-setting-gates'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-setting-gates-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

it("runs a headless host's Codex chats the way a paired desktop set its switch there", async () => {
  // A remote or WSL server: plain Node, no Electron, and no rollout default loaded.
  expect(process.versions.electron).toBeUndefined()
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  const gates = structuredAgentSettingGates(() => store.getSettings())
  const shares = () => gates.sharedCodexServers?.()
  const write = (experimentalSharedCodexServers: boolean) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      {
        id: 'settings',
        authToken: 'test',
        method: 'settings.update',
        params: { experimentalSharedCodexServers }
      },
      {
        callerScope: { kind: 'runtime-paired', grants: [] },
        pairedDeviceId: 'desktop-1',
        clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
      }
    )
  expect(shares()).toBe(false)

  await expect(write(true)).resolves.toMatchObject({
    ok: true,
    result: { settings: { experimentalSharedCodexServers: true } }
  })
  expect(shares()).toBe(true)

  // Recorded as a choice, so a rollout default can't undo turning it off.
  await expect(write(false)).resolves.toMatchObject({
    ok: true,
    result: { settings: { experimentalSharedCodexServers: false } }
  })
  expect(shares()).toBe(false)
  expect(store.getSettings().experimentalSharedCodexServersUserSet).toBe(true)
})
