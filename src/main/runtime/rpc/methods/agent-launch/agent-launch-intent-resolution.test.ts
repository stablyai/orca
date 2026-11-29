import { describe, expect, it, vi } from 'vitest'
import type { AgentLaunchParams } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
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

    it("passes while Kairo's launch of the agent is still starting", async () => {
      await expect(resolveReuse(true)).resolves.toMatchObject({
        intent: { reuseTerminal: { handle: 'term-1' } }
      })
    })

    it('refuses once no launch is starting', async () => {
      await expect(resolveReuse(false)).rejects.toThrow('agent_launch_terminal_not_running_agent')
    })
  })
})
