// A paired web client relayed to a WSL host is a browser there too: its runtime child is marked at
// sync, so the host's desktop-only settings gate refuses it as it refuses a browser paired directly.
import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS } from '../../../../shared/settings/host-owned-settings'
import { ArtifactCloudService } from '../../../artifacts/artifact-cloud-service'
import { SkillCloudService } from '../../../skills/cloud/skill-cloud-package-service'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { CLIENT_UI_METHODS } from '../methods/client-state/client-ui'
import { callerScopeOf } from './pairing/device-principal'
import { DeviceRegistry } from './pairing/device-registry'
import { RelayedRuntimeClients } from '../../mobile-desktop-relay/relayed-runtime-clients'
import { admitRuntimeClientRelay } from './runtime-client-relay-admission'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

let directory: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-relayed-browser-settings-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

const person = [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
// A value each desktop-only key accepts that differs from its default.
const written = {
  terminalScopeHistoryByWorktree: false,
  artifactSharingEnabled: true,
  agentSkillSharingEnabled: true,
  nestedWorkerMaxDepth: 9,
  orchestrationWorkerAutoReleaseEnabled: false,
  orchestrationCoordinatorApprovalsEnabled: true,
  externalPermissionReviewer: { enabled: true, scope: 'missing-auto', agentId: 'codex' }
}

/** The Windows desktop's sync list for one laptop, seen from a browser tab and from its app. */
function syncedEntries() {
  const desktop = new DeviceRegistry(mkdtempSync(join(directory, 'desktop-')))
  const laptop = desktop.addDevice('Laptop', 'runtime')
  const clients = new RelayedRuntimeClients()
  // `browser` is what the desktop's own callerScopeOf proved for each socket.
  clients.add('wsl', laptop.deviceId, true, 'tab')
  clients.add('wsl', laptop.deviceId, false, 'app')
  return clients.listFor('wsl', desktop.listDevices(), 'Windows')
}

it('refuses a relayed browser’s desktop-only settings on the host, and lets the desktop app write them', async () => {
  // Every desktop-only key is covered, including ones added later.
  expect(Object.keys(written).toSorted()).toEqual(
    [...PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS].toSorted()
  )
  const entries = syncedEntries()
  expect(entries.map((entry) => [entry.phoneKey.startsWith('browser:'), entry.browser])).toEqual([
    [true, true],
    [false, undefined]
  ])

  const host = new DeviceRegistry(mkdtempSync(join(directory, 'host-')))
  const windows = host.addDevice('Windows desktop', 'runtime')
  const [browserChild, appChild] = host.upsertDelegatedMobileDevices(windows, entries)
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  runtime.setArtifactService(new ArtifactCloudService(directory, () => true))
  runtime.setSkillCloudService(new SkillCloudService(directory))
  const dispatcher = new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS })
  const update = (child: typeof browserChild, params: unknown) =>
    dispatcher.dispatch(
      { id: 'settings', authToken: 'test', method: 'settings.update', params },
      {
        callerScope: callerScopeOf(host.getDevice(child!.deviceId)!),
        pairedDeviceId: child!.deviceId,
        // The web client's own person claim reaches the host as-is.
        clientCapabilities: person
      }
    )

  for (const [key, value] of Object.entries(written)) {
    await expect(update(browserChild, { [key]: value }), key).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
  }
  for (const [key, value] of Object.entries(written)) {
    await expect(update(appChild, { [key]: value }), key).resolves.toMatchObject({ ok: true })
  }
})

it('refuses to relay a browser’s desktop-only settings from the Windows desktop at all', async () => {
  const admit = (browser: boolean, params: unknown) =>
    admitRuntimeClientRelay({
      request: { method: 'settings.update', executionHost: 'runtime:wsl', params },
      device: { scope: 'runtime' },
      callerScope: { kind: 'runtime-paired', grants: [], ...(browser ? { browser: true } : {}) },
      encrypted: true,
      isOwnWslHost: async () => true,
      methodPolicy: async () => ({ permission: 'settings-write', share: 'not-shared' })
    })
  for (const [key, value] of Object.entries(written)) {
    await expect(admit(true, { [key]: value }), key).resolves.toMatchObject({
      kind: 'refused',
      code: 'forbidden'
    })
    await expect(admit(false, { [key]: value }), key).resolves.toEqual({
      kind: 'relay',
      environmentId: 'wsl'
    })
  }
  // Other settings still relay for a browser.
  await expect(admit(true, { theme: 'dark' })).resolves.toMatchObject({ kind: 'relay' })
})
