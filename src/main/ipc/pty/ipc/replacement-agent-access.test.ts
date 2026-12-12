import { expect, it, vi } from 'vitest'
import { runPtyIpcSpawn } from './spawn-run'
import { accountAccessConfigFixture } from '../../../agent-launch/access/account-access-config.test-fixture'
import { AGENT_IDENTITY_ENV_KEYS } from '../../../agent-launch/access/project-agent-access-environment'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { getLocalPtyProvider } from '../provider/registry'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { PtySpawnIpcDeps } from './spawn-types'
import { assertRuntimeReplacementAgentAccess } from '../runtime/spawn'
import { stopAgentPaneWithOptionalCodexAccountPrep } from '../host-env/codex-restart-runtime'
import {
  claimRuntimePaneCreate,
  pendingRuntimePaneCreatesByOwnerKey
} from '../pane/spawn-reservation'

vi.mock('../../../agent-launch/access/agent-access-settings-reader', () => ({
  readAgentAccessFile: vi.fn()
}))

it('keeps a denied replacement owner live and releases its reservation for a permitted retry', async () => {
  const f = await accountAccessConfigFixture()
  for (const key of AGENT_IDENTITY_ENV_KEYS) {
    vi.stubEnv(key, undefined)
  }
  const tabId = 'terminal-11111111-1111-4111-8111-111111111111'
  const leafId = '11111111-1111-4111-8111-111111111111'
  const worktreeId = `repo::${f.cwd}`
  const old = 'pty-running-before-denial'
  const ptyIdsByLeafId: Record<string, string> = { [leafId]: old }
  const session = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [worktreeId]: [{ id: tabId, worktreeId }] },
    terminalLayoutsByTabId: { [tabId]: { ptyIdsByLeafId } }
  }
  let live = true
  const reachedProvider = new Error('synthetic provider dispatch')
  const providerSpawn = vi.spyOn(getLocalPtyProvider(), 'spawn').mockRejectedValue(reachedProvider)
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: actual launch prep uses fixture settings; only durable owner reads/retirement are supplied here, and no OS process starts.
    const deps = {
      ...makeRuntimePtySpawnTestDeps('/bin/bash'),
      store: {
        ...f.store,
        getSettings: () => ({ ...getDefaultSettings(f.root), ...f.settings }),
        getWorkspaceSession: () => session,
        retirePtyBinding: async () => {
          delete session.terminalLayoutsByTabId[tabId].ptyIdsByLeafId[leafId]
          return true
        }
      },
      getSettings: () => ({ ...getDefaultSettings(f.root), ...f.settings }),
      adoptStablePane: async (args: Parameters<PtySpawnIpcDeps['adoptStablePane']>[0]) => {
        await args.spawnFresh?.({ mustExist: false })
        return null
      },
      stopReplacedPty: async () => {
        live = false
      },
      transitionSpawnHiddenRendererPtyDeliveryState: () => {},
      syncPtyBackgroundedDelivery: () => {}
    } as unknown as PtySpawnIpcDeps
    const request = {
      cols: 80,
      rows: 24,
      cwd: f.cwd,
      worktreeId,
      tabId,
      leafId,
      replacesPtyId: old,
      launchAgent: 'claude' as const,
      command: 'claude',
      env: f.env
    }
    f.project.config = { envVars: { ANTHROPIC_API_KEY: 'synthetic-denied-project-key' } }
    await expect(runPtyIpcSpawn(deps, request)).rejects.toThrow('could not be verified')
    expect(live).toBe(true)
    expect(session.terminalLayoutsByTabId[tabId].ptyIdsByLeafId[leafId]).toBe(old)

    const runtimeDeps = {
      ...makeRuntimePtySpawnTestDeps('/bin/bash'),
      store: deps.store,
      getSettings: deps.getSettings
    }
    const ownerKey = 'synthetic-runtime-replacement-access'
    const runtimeDenial = await stopAgentPaneWithOptionalCodexAccountPrep({
      ptyController: {
        write: () => true,
        kill: () => true,
        getForegroundProcess: async () => null,
        claimStablePaneCreate: () => claimRuntimePaneCreate(ownerKey),
        assertReplacementAgentAccess: (args, selected, homes) =>
          assertRuntimeReplacementAgentAccess(runtimeDeps, args, selected, homes),
        stopAndWait: async () => {
          live = false
          return true
        }
      },
      useCodexAccountPrep: false,
      intentionalPtyStops: { mark: () => () => {} },
      pty: { ptyId: old, worktreeId },
      tabId,
      leafId,
      paneKey: `${tabId}:${leafId}`,
      providerSession: null,
      command: 'claude',
      checkBeforeStop: () => null,
      replacementAccess: {
        store: f.store,
        request: { command: 'claude', launchAgent: 'claude' },
        prepare: () => ({
          cwd: f.cwd,
          env: { ...f.env, ANTHROPIC_API_KEY: 'synthetic-denied-runtime-key' }
        })
      }
    })
    expect(runtimeDenial).toMatchObject({
      ok: false,
      refusal: 'project_agent_access_denied',
      stopped: false
    })
    expect(live).toBe(true)
    runtimeDenial.release()
    expect(pendingRuntimePaneCreatesByOwnerKey.has(ownerKey)).toBe(false)

    f.project.config = { envVars: {} }
    await expect(runPtyIpcSpawn(deps, request)).rejects.toBe(reachedProvider)
    expect(live).toBe(false)
  } finally {
    providerSpawn.mockRestore()
    vi.unstubAllEnvs()
    await f.dispose()
  }
})
