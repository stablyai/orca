import { AGENT_LAUNCH_HANDLERS } from './agent-launch'
import { createWorktreeWithAgent } from '../workspaces/worktree-create-agent-launch'
import { expect, it, vi } from 'vitest'
import { callAgentLaunch, parseCliAgent, readCliAgentLaunch } from './agent-launch-request'
import type { RuntimeClient } from '../runtime/client'

it('launches an agent copy as its base agent carrying the copy id', () => {
  const flags = new Map<string, string | boolean>([
    ['agent', 'claude.code-mode'],
    ['model', 'claude-haiku-4-5']
  ])
  const agent = parseCliAgent('claude.code-mode')
  expect(readCliAgentLaunch(flags, agent, { createsWorktree: false })).toEqual({
    agent: 'claude',
    sessionOptions: { model: 'claude-haiku-4-5', agentCopy: 'claude.code-mode' }
  })
  expect(() => parseCliAgent('nope.code-mode')).toThrow('Unknown TUI agent "nope.code-mode"')
})

it('refuses a copy launch on a host that cannot start copies, before calling it', async () => {
  const call = vi.fn(async (method: string) => {
    if (method !== 'status.get') {
      throw new Error(`Unexpected RPC ${method}`)
    }
    return { result: { capabilities: ['agent.launch.v2', 'agent.launch.local-presentation.v1'] } }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal runs before any client method is used.
  const client = { call } as unknown as RuntimeClient
  await expect(
    callAgentLaunch(
      client,
      { agent: 'claude', sessionOptions: { agentCopy: 'claude.code-mode' } },
      { target: { kind: 'existing', worktree: 'id:wt' } },
      ['agent.launch.v2', 'agent.launch.local-presentation.v1']
    )
  ).rejects.toThrow('This Orca host cannot start agent copies.')
  expect(call).not.toHaveBeenCalled()
  await expect(
    AGENT_LAUNCH_HANDLERS['agent launch']!({
      flags: new Map([
        ['agent', 'claude.code-mode'],
        ['worktree', 'id:wt']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })
  ).rejects.toThrow('This Orca host cannot start agent copies.')
})

it('refuses a copy before the legacy worktree fallback can start its base agent', async () => {
  const writes: string[] = []
  const call = async (method: string) => {
    if (method === 'status.get') {
      return { result: { capabilities: [] } }
    }
    writes.push(method)
    throw new Error('unexpected workspace write')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the legacy launch only reads status before refusal.
  const client = { call } as unknown as RuntimeClient
  const flags = new Map([['agent', 'claude.off']])
  await expect(
    createWorktreeWithAgent({
      client,
      flags,
      create: { repo: 'repo', name: 'app' },
      json: true,
      launch: readCliAgentLaunch(flags, 'claude', { createsWorktree: true })
    })
  ).rejects.toThrow('This Orca host cannot start agent copies.')
  expect(writes).toEqual([])
})
