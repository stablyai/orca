import { describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { AgentSessionModelOption } from '../../../../../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { createGlobalSettingsFixture } from '../../../../../../../../shared/settings/global-settings-test-fixture'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { resolveFederatedWorkerLaunchPreferences } from './worker-launch-preferences'
import { prepareFederationWorkerLaunchOnHost } from './worker-opencode-model-preflight'

function makeModel(id: string, efforts: readonly string[]): AgentSessionModelOption {
  return {
    id,
    label: id,
    isDefault: false,
    efforts: efforts.map((value) => ({ value, label: value }))
  }
}

function makeFederatedRuntime(args: {
  nativeHost?: boolean
  readListing: (options: Record<string, unknown>) => Promise<{
    origin: string
    models: AgentSessionModelOption[]
  }>
}): OrcaRuntimeService {
  const settings = createGlobalSettingsFixture()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prepareFederationWorkerLaunchOnHost only calls these mocked runtime hooks.
  return {
    requireStore: () => ({ getSettings: () => settings }),
    resolveOrchestrationAgentLauncher: vi.fn((agent: string) => agent),
    validateOrchestrationAgentLauncher: vi.fn(),
    startsOrchestrationAgentOnNativeHost: vi.fn(async () => args.nativeHost ?? true),
    structuredAgentModelCatalog: vi.fn(async () => ({ read: args.readListing }))
  } as unknown as OrcaRuntimeService
}

describe('federated worker-start Antigravity listed efforts', () => {
  it('defers discovered Antigravity efforts on the calling host', () => {
    expect(
      resolveFederatedWorkerLaunchPreferences({
        params: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' },
        createsWorktree: false,
        capabilities: [ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY],
        serverName: 'remote-box'
      })
    ).toMatchObject({ model: 'gemini-4-neon', effort: 'xhigh' })

    expect(() =>
      resolveFederatedWorkerLaunchPreferences({
        params: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'turbo' },
        createsWorktree: false,
        capabilities: [ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY],
        serverName: 'remote-box'
      })
    ).toThrow('Agent antigravity model gemini-4-neon does not support effort turbo.')
  })

  it('validates federated launches against the remote listing with relist', async () => {
    const readListing = vi.fn(async (options: Record<string, unknown>) => ({
      origin: 'live-session',
      models: [
        makeModel(
          'gemini-4-neon',
          options.relist ? ['low', 'medium', 'high', 'xhigh'] : ['low', 'medium', 'high']
        )
      ]
    }))
    const baseParams = {
      dispatchId: 'ctx_fed_1',
      taskId: 'task_fed_1',
      taskSpec: 'check',
      protocolVersion: 3 as const,
      worktree: 'id:wt-1',
      agent: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'xhigh'
    }

    const accepted = await prepareFederationWorkerLaunchOnHost({
      params: baseParams,
      createsWorktree: false,
      runtime: makeFederatedRuntime({ readListing })
    })
    expect(accepted.launch.preferences).toEqual({
      model: 'gemini-4-neon',
      effort: 'xhigh',
      listedEfforts: ['low', 'medium', 'high', 'xhigh']
    })
    expect(readListing).toHaveBeenCalledWith(expect.objectContaining({ relist: true }))

    await expect(
      prepareFederationWorkerLaunchOnHost({
        params: baseParams,
        createsWorktree: false,
        runtime: makeFederatedRuntime({ nativeHost: false, readListing })
      })
    ).rejects.toThrow('Agent antigravity model gemini-4-neon does not support effort xhigh.')
  })
})
