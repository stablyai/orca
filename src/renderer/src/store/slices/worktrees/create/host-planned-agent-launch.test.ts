import { afterEach, expect, it, vi } from 'vitest'
import { RUNTIME_CAPABILITIES } from '#shared/remote-runtime/protocol/protocol-version'
import { createWorktreeOnRuntimeHost } from './host-planned-agent-launch'

afterEach(() => vi.unstubAllGlobals())

async function create(environmentId: string, lostAnswers: number, capabilities: readonly string[]) {
  const creates: Record<string, unknown>[] = []
  let asked = 0
  let lastCheck: unknown
  const call = async (request: {
    method: string
    params: Record<string, unknown>
    wake?: boolean
    personAsked?: boolean
  }) => {
    const { method, params, wake, personAsked } = request
    const reply = { id: '1', ok: true, _meta: { runtimeId: environmentId } }
    if (method !== 'status.get') {
      creates.push(params)
      return { ...reply, result: { worktree: { id: 'w', path: '/w' } } }
    }
    asked += 1
    lastCheck = { wake, personAsked }
    if (asked <= lostAnswers) {
      throw new Error('Runtime request timed out')
    }
    return {
      ...reply,
      result: {
        runtimeId: environmentId,
        runtimeProtocolVersion: 3,
        minCompatibleRuntimeClientVersion: 2,
        capabilities
      }
    }
  }
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
  const outcome = await createWorktreeOnRuntimeHost(
    environmentId,
    {
      repoId: 'r',
      name: 'n',
      startup: { command: 'claude --dangerously-skip-permissions' },
      options: { hostAgentLaunch: { agent: 'claude', prompt: 'p' } }
    },
    { name: 'n' },
    { nestWorkspaces: true }
  ).then(
    () => 'created',
    () => 'stopped'
  )
  return {
    outcome,
    creates: creates.map((sent) => sent.startupCommand ?? sent.startupAgent),
    lastCheck
  }
}

// Without both, a crashed WSL host is not started again for the person's create.
const lastCheck = { wake: true, personAsked: true }

it('never takes lost status answers for an older host', async () => {
  expect(await create('lost-twice', 2, RUNTIME_CAPABILITIES)).toEqual({
    outcome: 'created',
    creates: ['claude'],
    lastCheck
  })
  expect(await create('lost-always', Infinity, RUNTIME_CAPABILITIES)).toEqual({
    outcome: 'stopped',
    creates: [],
    lastCheck
  })
  expect(await create('older', 2, [])).toEqual({
    outcome: 'created',
    creates: ['claude --dangerously-skip-permissions'],
    lastCheck
  })
})
