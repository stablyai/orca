import { expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import {
  callAgentLaunch,
  readCliAgentLaunch,
  resolveCliCustomTerminalAgentId
} from './agent-launch-request'

const OLDER_HOST = ['agent.launch.v2', 'agent.launch.local-presentation.v1']

it('sends an Antigravity effort outside the built-in list only to a host that checks it', async () => {
  const call = vi.fn(async () => ({
    result: {
      outcome: { kind: 'terminal', handle: 'term-1' },
      worktreeId: 'wt-1',
      receipt: { mode: 'terminal', preferred: 'terminal', reason: 'user_default', detail: '' }
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callAgentLaunch uses only client.call.
  const client = { call } as unknown as RuntimeClient
  const launch = (effort: string, capabilities: string[]) =>
    callAgentLaunch(
      client,
      readCliAgentLaunch(
        new Map([
          ['model', 'gemini-4-neon'],
          ['effort', effort]
        ]),
        'antigravity',
        { createsWorktree: false }
      ),
      { target: { kind: 'existing', worktree: 'id:wt-1' } },
      capabilities
    )

  await expect(launch('xhigh', OLDER_HOST)).rejects.toThrow('does not support effort xhigh')
  expect(call).not.toHaveBeenCalled()

  await launch('high', OLDER_HOST)
  await launch('xhigh', [...OLDER_HOST, 'agent.launch.antigravity-listed-effort.v1'])
  expect(call).toHaveBeenCalledTimes(2)
})

it('resolves custom terminal agent by exact id before label matches', async () => {
  const call = vi.fn(async () => ({
    result: {
      settings: {
        customTerminalAgents: [
          {
            id: 'custom-terminal:other',
            label: 'custom-terminal:alpha',
            command: 'other',
            promptInjectionMode: 'argv',
            envNames: []
          },
          {
            id: 'custom-terminal:alpha',
            label: 'Alpha Tool',
            command: 'alpha',
            promptInjectionMode: 'argv',
            envNames: []
          }
        ]
      }
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveCliCustomTerminalAgentId uses only client.call.
  const client = { call } as unknown as RuntimeClient
  const caps = ['settings.agent-launch.custom-terminal.v1']

  await expect(
    resolveCliCustomTerminalAgentId(client, 'custom-terminal:alpha', caps)
  ).resolves.toEqual({ id: 'custom-terminal:alpha', label: 'Alpha Tool' })
  await expect(resolveCliCustomTerminalAgentId(client, 'alpha tool', caps)).resolves.toEqual({
    id: 'custom-terminal:alpha',
    label: 'Alpha Tool'
  })
})
