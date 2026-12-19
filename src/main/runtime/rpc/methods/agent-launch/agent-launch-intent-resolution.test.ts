import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentLaunchParams } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import { parseAgyModelListing } from '../../../../antigravity/antigravity-model-listing'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { resolveUnlaunchedIntent } from './agent-launch-intent-resolution'

function resolveWithDisabled(disabledTuiAgents: string[], params: Partial<AgentLaunchParams>) {
  const showTerminalWorkspaceLaunchScope = vi.fn(async () => {
    throw new Error('workspace_resolved')
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolution reads only these members before the stubbed workspace lookup throws.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({ disabledTuiAgents }) }),
    showTerminalWorkspaceLaunchScope
  } as unknown as OrcaRuntimeService
  const resolved = resolveUnlaunchedIntent(
    { agent: 'opencode', target: { kind: 'existing', worktree: 'id:wt' }, ...params },
    runtime,
    null
  )
  return { resolved, showTerminalWorkspaceLaunchScope }
}

describe('resolveUnlaunchedIntent', () => {
  it.each(['chat', 'terminal'] as const)(
    'refuses a disabled agent on the %s surface before resolving its workspace',
    async (surface) => {
      const { resolved, showTerminalWorkspaceLaunchScope } = resolveWithDisabled(['opencode'], {
        surface
      })
      await expect(resolved).rejects.toMatchObject({
        code: 'agent_unconfigured',
        message: 'Agent opencode is disabled. Choose an enabled agent.'
      })
      expect(showTerminalWorkspaceLaunchScope).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['an enabled agent', ['codex'], { surface: 'chat' as const }],
    [
      'a prompt for a terminal a disabled agent already runs',
      ['opencode'],
      { reuseTerminal: { handle: 'term-1' } }
    ]
  ])('resolves %s', async (_, disabled, params) => {
    const { resolved, showTerminalWorkspaceLaunchScope } = resolveWithDisabled(disabled, params)
    await expect(resolved).rejects.toThrow('workspace_resolved')
    expect(showTerminalWorkspaceLaunchScope).toHaveBeenCalledOnce()
  })

  describe('reusing a terminal that shows no agent yet', () => {
    function resolveReuse(launchStarting: boolean) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse resolution reads only these members.
      const runtime = {
        showTerminalWorkspaceLaunchScope: async () => ({
          id: 'wt',
          path: '/wt',
          connectionId: null
        }),
        showTerminal: async () => ({ worktreeId: 'wt' }),
        isTerminalLaunchStarting: (handle: string, agent: string) =>
          launchStarting && handle === 'term-1' && agent === 'antigravity',
        isTerminalRunningAgent: async () => false
      } as unknown as OrcaRuntimeService
      return resolveUnlaunchedIntent(
        {
          agent: 'antigravity',
          target: { kind: 'existing', worktree: 'id:wt' },
          reuseTerminal: { handle: 'term-1' }
        },
        runtime,
        null
      )
    }

    it("passes while Orca's launch of the agent is still starting", async () => {
      await expect(resolveReuse(true)).resolves.toMatchObject({
        intent: { reuseTerminal: { handle: 'term-1' } }
      })
    })

    it('refuses once no launch is starting', async () => {
      await expect(resolveReuse(false)).rejects.toThrow('agent_launch_terminal_not_running_agent')
    })
  })

  describe('Antigravity discovered effort validation', () => {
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
        'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)'
      ].join('\n')
    )

    function resolveAntigravity(
      params: Partial<AgentLaunchParams>,
      options: {
        catalogResult?: AgentSessionModelCatalogResult | null
        workspace?: { id: string; path: string; connectionId: string | null }
        resolveAgentDetectionHost?: OrcaRuntimeService['resolveAgentDetectionHost']
        showRepo?: OrcaRuntimeService['showRepo']
      } = {}
    ) {
      const catalogResult =
        options.catalogResult === undefined
          ? { origin: 'probe' as const, models: DISCOVERED_MODELS, fetchedAt: 1 }
          : options.catalogResult
      const readCatalog = vi.fn(async () => catalogResult ?? { origin: 'unknown' as const })
      const structuredAgentModelCatalog = vi.fn(async () =>
        catalogResult ? { read: readCatalog } : undefined
      )
      const showTerminalWorkspaceLaunchScope = vi.fn(
        async () => options.workspace ?? { id: 'wt', path: '/wt', connectionId: null }
      )
      const stub = {
        requireStore: () => ({ getSettings: () => ({ disabledTuiAgents: [] }) }),
        getClientSettings: () => ({}),
        showTerminalWorkspaceLaunchScope,
        getStructuredAgentSessionCreateSupport: async () => ({ supported: true }),
        structuredAgentModelCatalog,
        ...(options.resolveAgentDetectionHost
          ? { resolveAgentDetectionHost: options.resolveAgentDetectionHost }
          : {}),
        ...(options.showRepo ? { showRepo: options.showRepo } : {})
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Antigravity intent resolution only reads these members.
      const runtime = stub as unknown as OrcaRuntimeService
      const resolved = resolveUnlaunchedIntent(
        {
          agent: 'antigravity',
          target: { kind: 'existing', worktree: 'id:wt' },
          ...params
        },
        runtime,
        null
      )
      return {
        resolved,
        readCatalog,
        structuredAgentModelCatalog,
        showTerminalWorkspaceLaunchScope
      }
    }

    it('accepts discovered xhigh with trimmed options, carries acceptedEfforts, and rejects unsupported models', async () => {
      const terminal = resolveAntigravity({
        surface: 'terminal',
        sessionOptions: { model: ' gemini-4-neon ', effort: ' xhigh ' }
      })
      await expect(terminal.resolved).resolves.toMatchObject({
        decidedMode: { mode: 'terminal' },
        intent: {
          agent: 'antigravity',
          sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' },
          acceptedEfforts: ['low', 'medium', 'high', 'xhigh']
        }
      })
      expect(terminal.readCatalog).toHaveBeenCalledWith({
        agent: 'antigravity',
        waitForListing: true,
        progress: false,
        verifiedOnly: true
      })

      const chat = resolveAntigravity({
        surface: 'chat',
        sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' }
      })
      await expect(chat.resolved).resolves.toMatchObject({
        decidedMode: { mode: 'structured' },
        intent: {
          agent: 'antigravity',
          sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' },
          acceptedEfforts: ['low', 'medium', 'high', 'xhigh']
        }
      })

      for (const model of ['gemini-4-carbon', 'gemini-pro-orchestrator', 'gpt-oss-120b-medium']) {
        const { resolved } = resolveAntigravity({
          surface: 'terminal',
          sessionOptions: { model, effort: 'xhigh' }
        })
        await expect(resolved).rejects.toMatchObject({
          code: 'invalid_argument',
          message: `Agent antigravity model ${model} does not support effort xhigh.`
        })
      }
    })

    it('fails closed when the catalog is unavailable while keeping static high fast', async () => {
      const unavailable = resolveAntigravity(
        { surface: 'terminal', sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' } },
        { catalogResult: null }
      )
      await expect(unavailable.resolved).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining('Antigravity model catalog is unavailable')
      })

      const staticHigh = resolveAntigravity({
        surface: 'terminal',
        sessionOptions: { model: 'gemini-4-neon', effort: 'high' }
      })
      await expect(staticHigh.resolved).resolves.toMatchObject({
        decidedMode: { mode: 'terminal' },
        intent: { sessionOptions: { model: 'gemini-4-neon', effort: 'high' } }
      })
      expect(staticHigh.structuredAgentModelCatalog).not.toHaveBeenCalled()
      expect(staticHigh.readCatalog).not.toHaveBeenCalled()
    })

    it('fails closed on SSH and Windows WSL targets without querying the local catalog', async () => {
      const ssh = resolveAntigravity(
        { surface: 'terminal', sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' } },
        { workspace: { id: 'wt-ssh', path: '/srv/repo', connectionId: 'ssh-box' } }
      )
      await expect(ssh.resolved).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining('SSH workspaces outside the native Orca host')
      })
      expect(ssh.structuredAgentModelCatalog).not.toHaveBeenCalled()

      const wslUnc = resolveAntigravity(
        { surface: 'terminal', sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' } },
        {
          workspace: {
            id: 'wt-wsl',
            path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
            connectionId: null
          }
        }
      )
      await expect(wslUnc.resolved).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining('Windows WSL workspaces outside the native Orca host')
      })
      expect(wslUnc.structuredAgentModelCatalog).not.toHaveBeenCalled()

      const wslRuntime = resolveAntigravity(
        { surface: 'terminal', sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' } },
        {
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
        }
      )
      await expect(wslRuntime.resolved).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining('Windows WSL workspaces outside the native Orca host')
      })
      expect(wslRuntime.structuredAgentModelCatalog).not.toHaveBeenCalled()

      const sshWorktreeCreate = resolveAntigravity(
        {
          surface: 'terminal',
          target: { kind: 'create-worktree', create: { repo: 'id:repo-ssh' } },
          sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' }
        },
        {
          showRepo: async () => ({
            id: 'repo-ssh',
            displayName: 'repo-ssh',
            path: '/srv/repo',
            badgeColor: '#000',
            addedAt: 0,
            connectionId: 'ssh-box'
          })
        }
      )
      await expect(sshWorktreeCreate.resolved).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining('SSH workspaces outside the native Orca host')
      })
      expect(sshWorktreeCreate.structuredAgentModelCatalog).not.toHaveBeenCalled()

      const sshStaticHigh = resolveAntigravity(
        { surface: 'terminal', sessionOptions: { model: 'gemini-4-neon', effort: 'high' } },
        { workspace: { id: 'wt-ssh', path: '/srv/repo', connectionId: 'ssh-box' } }
      )
      await expect(sshStaticHigh.resolved).resolves.toMatchObject({
        decidedMode: { mode: 'terminal' },
        intent: { sessionOptions: { model: 'gemini-4-neon', effort: 'high' } }
      })
      expect(sshStaticHigh.structuredAgentModelCatalog).not.toHaveBeenCalled()
    })
  })
})
