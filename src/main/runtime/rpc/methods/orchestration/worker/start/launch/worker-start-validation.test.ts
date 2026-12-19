import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TUI_AGENT_AUTO_PICK_ORDER } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { AgentSessionModelCatalogResult } from '../../../../../../../../shared/agent-session/agent-session-wire'
import { resolveAgentLaunchCommand } from '../../../../../../../../shared/agent-launch/startup/tui-agent-launch-command'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { parseAgyModelListing } from '../../../../../../../antigravity/antigravity-model-listing'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { callRemoteStartWithRetryLaunchFallback } from '../worker-retry-launch-defaults'
import { resolveFederatedWorkerLaunchPreferences } from './worker-launch-preferences'

const detectAgentsOnHost = vi.fn()
const assertAgentDetectionHostRunning = vi.fn()

vi.mock('../../../../../../../preflight/workspace-agent-detection', () => ({
  HOST_DEFAULT_AGENT_DETECTION: { kind: 'local' },
  resolveConfiguredWindowsAgentDetectionHost: () => ({ kind: 'local' }),
  assertAgentDetectionHostRunning: (...args: unknown[]) => assertAgentDetectionHostRunning(...args),
  detectAgentsOnHost: (...args: unknown[]) => detectAgentsOnHost(...args)
}))

import {
  prepareFederationAttachmentWorkerStart,
  prepareLocalWorkerStart
} from './worker-start-validation'

function fakeRuntime(disabledTuiAgents: string[] = []): OrcaRuntimeService {
  const stub = {
    getClientSettings: () => ({ disabledTuiAgents }),
    requireStore: () => ({ getSettings: () => ({ agentCmdOverrides: undefined }) })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: missing-agent validation only reads getClientSettings and requireStore on this test stub.
  return stub as OrcaRuntimeService
}

describe('worker-start missing-agent hint', () => {
  beforeEach(() => {
    detectAgentsOnHost.mockReset()
    assertAgentDetectionHostRunning.mockReset()
    assertAgentDetectionHostRunning.mockResolvedValue(undefined)
  })

  it('lists only installed enabled agents when host detection succeeds', async () => {
    detectAgentsOnHost.mockResolvedValue(['codex', 'claude', 'goose'])

    await expect(
      prepareLocalWorkerStart({
        params: { from: 'coordinator', spec: 'test' },
        createsWorktree: false,
        runtime: fakeRuntime(['goose'])
      })
    ).rejects.toThrow(
      'A configured --agent is required when worker-start creates a terminal. Pass --agent with one of: claude, codex.'
    )
    expect(detectAgentsOnHost).toHaveBeenCalledTimes(1)
  })

  it('falls back to enabled agents when host detection cannot be read', async () => {
    detectAgentsOnHost.mockRejectedValue(new Error('probe failed'))

    await expect(
      prepareLocalWorkerStart({
        params: { from: 'coordinator', spec: 'test' },
        createsWorktree: false,
        runtime: fakeRuntime(['goose'])
      })
    ).rejects.toThrow(/Pass --agent with one of the enabled agents: claude, /)
  })

  it('skips host detection when every agent is disabled', async () => {
    await expect(
      prepareLocalWorkerStart({
        params: { from: 'coordinator', spec: 'test' },
        createsWorktree: false,
        runtime: fakeRuntime([...TUI_AGENT_AUTO_PICK_ORDER])
      })
    ).rejects.toThrow('A configured --agent is required when worker-start creates a terminal.')
    expect(detectAgentsOnHost).not.toHaveBeenCalled()
  })

  it('deduplicates concurrent missing-agent detection calls', async () => {
    let resolveDetect!: (agents: string[]) => void
    detectAgentsOnHost.mockImplementation(
      () =>
        new Promise<string[]>((resolve) => {
          resolveDetect = resolve
        })
    )
    const runtime = fakeRuntime([])
    const calls = Array.from({ length: 12 }, () =>
      prepareLocalWorkerStart({
        params: { from: 'coordinator', spec: 'test' },
        createsWorktree: false,
        runtime
      }).catch((err: Error) => err.message)
    )
    await Promise.resolve()
    resolveDetect(['claude', 'codex'])
    const messages = await Promise.all(calls)

    expect(detectAgentsOnHost).toHaveBeenCalledTimes(1)
    for (const msg of messages) {
      expect(msg).toContain('Pass --agent with one of: claude, codex.')
    }
  })
})

describe('worker-start Antigravity discovered effort validation', () => {
  const DISCOVERED_MODELS = parseAgyModelListing(
    [
      'gemini-4-neon-low\tGemini 4 Neon (Low)',
      'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
      'gemini-4-neon-high\tGemini 4 Neon (High)',
      'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
      'gemini-4-carbon-low\tGemini 4 Carbon (Low)',
      'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
      'gemini-4-carbon-high\tGemini 4 Carbon (High)',
      'gemini-pro-orchestrator\tOrchestrator (Carbon)',
      'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)',
      'magpie/copilot/gemini-4-neon:low\tGemini 4 Neon (Low)',
      'magpie/copilot/gemini-4-neon:xhigh\tGemini 4 Neon (XHigh)'
    ].join('\n')
  )

  function antigravityRuntime(
    readImpl: () => Promise<AgentSessionModelCatalogResult> = async () => ({
      origin: 'probe',
      models: DISCOVERED_MODELS,
      fetchedAt: 1
    }),
    options: {
      hasCatalog?: boolean
      showTerminalWorkspaceLaunchScope?: OrcaRuntimeService['showTerminalWorkspaceLaunchScope']
      resolveAgentDetectionHost?: OrcaRuntimeService['resolveAgentDetectionHost']
    } = {}
  ) {
    const hasCatalog = options.hasCatalog ?? true
    const read = vi.fn(readImpl)
    const structuredAgentModelCatalog = vi.fn(async () => (hasCatalog ? { read } : undefined))
    const stub = {
      validateOrchestrationAgentLauncher: () => {},
      structuredAgentModelCatalog,
      ...(options.showTerminalWorkspaceLaunchScope
        ? { showTerminalWorkspaceLaunchScope: options.showTerminalWorkspaceLaunchScope }
        : {}),
      ...(options.resolveAgentDetectionHost
        ? { resolveAgentDetectionHost: options.resolveAgentDetectionHost }
        : {})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Antigravity worker validation only reads these members.
    const runtime = stub as unknown as OrcaRuntimeService
    return { runtime, read, structuredAgentModelCatalog }
  }

  it('accepts discovered xhigh for local, federated, and follow-up starts while rejecting unsupported models', async () => {
    const { runtime, read } = antigravityRuntime()
    const local = await prepareLocalWorkerStart({
      params: {
        from: 'coordinator',
        spec: 'test',
        agent: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'xhigh'
      },
      createsWorktree: true,
      runtime
    })
    expect(local.launch).toEqual({
      preferences: { model: 'gemini-4-neon', effort: 'xhigh' },
      receipt: {
        requested: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' },
        effective: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }
      },
      acceptedEfforts: ['low', 'medium', 'high', 'xhigh']
    })
    expect(read).toHaveBeenCalledWith({
      agent: 'antigravity',
      waitForListing: true,
      progress: false,
      verifiedOnly: true
    })

    const terminal = resolveAgentLaunchCommand({
      agent: 'antigravity',
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      sessionOptions: local.launch.preferences,
      sessionOptionsOverrideAgentArgs: true,
      acceptedEfforts: local.launch.acceptedEfforts
    })
    expect(terminal).toMatchObject({
      ok: true,
      command: "agy '--model' 'gemini-4-neon' '--effort' 'xhigh'"
    })

    const federated = await prepareFederationAttachmentWorkerStart({
      params: {
        runId: 'run-1',
        dispatchId: 'disp-1',
        taskId: 'task-1',
        taskSpec: 'test',
        protocolVersion: 1,
        worktree: 'id:wt-1',
        agent: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'xhigh'
      },
      createsWorktree: false,
      runtime
    })
    expect(federated.launch.acceptedEfforts).toEqual(['low', 'medium', 'high', 'xhigh'])

    const followUp = await prepareLocalWorkerStart({
      params: {
        from: 'coordinator',
        spec: 'follow-up',
        agent: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'xhigh',
        inheritedLaunchPreferences: true
      },
      createsWorktree: false,
      runtime
    })
    expect(followUp.launch.preferences).toEqual({ model: 'gemini-4-neon', effort: 'xhigh' })
    expect(followUp.launch.warning).toBeUndefined()

    for (const model of ['gemini-4-carbon', 'gemini-pro-orchestrator']) {
      await expect(
        prepareLocalWorkerStart({
          params: {
            from: 'coordinator',
            spec: 'test',
            agent: 'antigravity',
            model,
            effort: 'xhigh'
          },
          createsWorktree: false,
          runtime
        })
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: `Agent antigravity model ${model} does not support effort xhigh.`
      })
    }

    const dropped = await prepareLocalWorkerStart({
      params: {
        from: 'coordinator',
        spec: 'follow-up',
        agent: 'antigravity',
        model: 'gemini-4-carbon',
        effort: 'xhigh',
        inheritedLaunchPreferences: true
      },
      createsWorktree: false,
      runtime
    })
    expect(dropped.launch.preferences).toBeUndefined()
    expect(dropped.launch.warning).toContain(
      'Agent antigravity model gemini-4-carbon does not support effort xhigh.'
    )
  })

  it('validates hyphen and colon leveled ids against the catalog without stripping single-level ids', async () => {
    const { runtime } = antigravityRuntime()
    await expect(
      prepareLocalWorkerStart({
        params: {
          from: 'coordinator',
          spec: 'test',
          agent: 'antigravity',
          model: 'gpt-oss-120b-medium',
          effort: 'xhigh'
        },
        createsWorktree: false,
        runtime
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Agent antigravity model gpt-oss-120b-medium does not support effort xhigh.'
    })

    const matched = await prepareLocalWorkerStart({
      params: {
        from: 'coordinator',
        spec: 'test',
        agent: 'antigravity',
        model: 'gemini-4-neon-xhigh',
        effort: 'xhigh'
      },
      createsWorktree: false,
      runtime
    })
    expect(matched.launch.preferences).toEqual({ model: 'gemini-4-neon-xhigh', effort: 'xhigh' })

    const releveled = await prepareLocalWorkerStart({
      params: {
        from: 'coordinator',
        spec: 'test',
        agent: 'antigravity',
        model: 'gemini-4-neon-low',
        effort: 'xhigh'
      },
      createsWorktree: false,
      runtime
    })
    expect(releveled.launch.preferences).toEqual({ model: 'gemini-4-neon-low', effort: 'xhigh' })

    const colonMatched = await prepareLocalWorkerStart({
      params: {
        from: 'coordinator',
        spec: 'test',
        agent: 'antigravity',
        model: 'magpie/copilot/gemini-4-neon:xhigh',
        effort: 'xhigh'
      },
      createsWorktree: false,
      runtime
    })
    expect(colonMatched.launch.preferences).toEqual({
      model: 'magpie/copilot/gemini-4-neon:xhigh',
      effort: 'xhigh'
    })

    for (const [model, effort] of [
      ['gemini-4-neon-xhigh', 'max'],
      ['gemini-4-neon-max', 'xhigh'],
      ['gemini-4-neon:xhigh', 'xhigh'],
      ['magpie/copilot/gemini-4-neon:low', 'xhigh'],
      ['magpie/copilot/gemini-4-neon-xhigh', 'xhigh']
    ]) {
      await expect(
        prepareLocalWorkerStart({
          params: { from: 'coordinator', spec: 'test', agent: 'antigravity', model, effort },
          createsWorktree: false,
          runtime
        })
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: `Agent antigravity model ${model} does not support effort ${effort}.`
      })
    }
  })

  it('fails closed on unavailable or failed catalogs while keeping static high fast', async () => {
    const unknownCatalog = antigravityRuntime(async () => ({ origin: 'unknown' }))
    await expect(
      prepareLocalWorkerStart({
        params: {
          from: 'coordinator',
          spec: 'test',
          agent: 'antigravity',
          model: 'gemini-4-neon',
          effort: 'xhigh'
        },
        createsWorktree: false,
        runtime: unknownCatalog.runtime
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('Antigravity model catalog is unavailable')
    })

    const failedProbe = antigravityRuntime(async () => {
      throw new Error('agy catalog timed out')
    })
    await expect(
      prepareLocalWorkerStart({
        params: {
          from: 'coordinator',
          spec: 'test',
          agent: 'antigravity',
          model: 'gemini-4-neon',
          effort: 'xhigh'
        },
        createsWorktree: false,
        runtime: failedProbe.runtime
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('Antigravity model catalog is unavailable')
    })

    const withCatalog = antigravityRuntime()
    const staticHigh = await prepareLocalWorkerStart({
      params: {
        from: 'coordinator',
        spec: 'test',
        agent: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high'
      },
      createsWorktree: false,
      runtime: withCatalog.runtime
    })
    expect(staticHigh.launch.preferences).toEqual({ model: 'gemini-4-neon', effort: 'high' })
    expect(withCatalog.structuredAgentModelCatalog).not.toHaveBeenCalled()
    expect(withCatalog.read).not.toHaveBeenCalled()
  })

  it('fails closed on SSH and Windows WSL worker targets without querying the local catalog', async () => {
    const ssh = antigravityRuntime(undefined, {
      showTerminalWorkspaceLaunchScope: async () => ({
        id: 'wt-ssh',
        path: '/srv/repo',
        connectionId: 'ssh-box',
        repo: null,
        folderWorkspace: null
      })
    })
    await expect(
      prepareLocalWorkerStart({
        params: {
          from: 'coordinator',
          spec: 'test',
          agent: 'antigravity',
          model: 'gemini-4-neon',
          effort: 'xhigh'
        },
        createsWorktree: false,
        runtime: ssh.runtime,
        resolveTarget: async () => ({ worktree: 'id:wt-ssh' })
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('SSH workspaces outside the native Orca host')
    })
    expect(ssh.structuredAgentModelCatalog).not.toHaveBeenCalled()

    const inheritedSsh = await prepareLocalWorkerStart({
      params: {
        from: 'coordinator',
        spec: 'follow-up',
        agent: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'xhigh',
        inheritedLaunchPreferences: true
      },
      createsWorktree: false,
      runtime: ssh.runtime,
      resolveTarget: async () => ({ worktree: 'id:wt-ssh' })
    })
    expect(inheritedSsh.launch.preferences).toBeUndefined()
    expect(inheritedSsh.launch.warning).toContain('SSH workspaces outside the native Orca host')
    expect(ssh.structuredAgentModelCatalog).not.toHaveBeenCalled()

    const wsl = antigravityRuntime(undefined, {
      resolveAgentDetectionHost: async () => ({
        kind: 'local',
        context: {
          projectRuntime: {
            status: 'resolved',
            runtime: {
              kind: 'wsl',
              hostPlatform: 'wsl',
              projectId: 'proj-wsl',
              distro: 'Ubuntu',
              reason: 'project-override',
              cacheKey: 'wsl:Ubuntu'
            }
          }
        }
      })
    })
    await expect(
      prepareLocalWorkerStart({
        params: {
          from: 'coordinator',
          spec: 'test',
          agent: 'antigravity',
          model: 'gemini-4-neon',
          effort: 'xhigh'
        },
        createsWorktree: true,
        runtime: wsl.runtime,
        resolveTarget: async () => ({ repo: 'id:repo-wsl' })
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('Windows WSL workspaces outside the native Orca host')
    })
    expect(wsl.structuredAgentModelCatalog).not.toHaveBeenCalled()

    const staticHighOnSsh = await prepareLocalWorkerStart({
      params: {
        from: 'coordinator',
        spec: 'test',
        agent: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high'
      },
      createsWorktree: false,
      runtime: ssh.runtime,
      resolveTarget: async () => ({ worktree: 'id:wt-ssh' })
    })
    expect(staticHighOnSsh.launch.preferences).toEqual({ model: 'gemini-4-neon', effort: 'high' })
    expect(ssh.structuredAgentModelCatalog).not.toHaveBeenCalled()
  })

  it('defers xhigh on the federated sender, refuses bogus spellings, and drops inherited xhigh on remote catalog refusals', async () => {
    const deferred = resolveFederatedWorkerLaunchPreferences({
      params: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' },
      createsWorktree: false,
      capabilities: [ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY],
      serverName: 'remote-box'
    })
    expect(deferred).toMatchObject({ model: 'gemini-4-neon', effort: 'xhigh' })

    expect(() =>
      resolveFederatedWorkerLaunchPreferences({
        params: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'turbo' },
        createsWorktree: false,
        capabilities: [ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY],
        serverName: 'remote-box'
      })
    ).toThrow(expect.objectContaining({ code: 'invalid_argument' }))

    for (const refusal of [
      'Could not verify whether agent antigravity model gemini-4-neon supports effort xhigh because the Antigravity model catalog is unavailable.',
      'Could not verify whether agent antigravity model gemini-4-neon supports effort xhigh because discovered Antigravity efforts cannot be verified for SSH workspaces outside the native Orca host.'
    ]) {
      const fallback = await callRemoteStartWithRetryLaunchFallback({
        inherited: true,
        model: 'gemini-4-neon',
        effort: 'xhigh',
        send: async ({ model, effort }) => {
          if (model || effort) {
            throw new OrchestrationError('invalid_argument', refusal)
          }
          return 'retried-without-effort'
        }
      })
      expect(fallback).toMatchObject({
        result: 'retried-without-effort',
        droppedWarning: expect.stringContaining(refusal)
      })
    }
  })
})
