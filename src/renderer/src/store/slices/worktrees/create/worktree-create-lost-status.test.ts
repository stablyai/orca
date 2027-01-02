import { afterEach, expect, it, vi } from 'vitest'
import { RUNTIME_CAPABILITIES } from '#shared/remote-runtime/protocol/protocol-version'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createWorktreeOnRuntimeHost } from './host-planned-agent-launch'
import type { WorktreeCreateDelivery } from './worktree-create-payload'

afterEach(() => {
  vi.unstubAllGlobals()
  replaceRuntimeEnvironmentRevisions([])
})

async function create(environmentId: string, lostAnswers: number, capabilities: readonly string[]) {
  const creates: Record<string, unknown>[] = []
  const pair = (pairingRevision: number) =>
    replaceRuntimeEnvironmentRevisions([{ id: environmentId, createdAt: 1, pairingRevision }])
  pair(1)
  const revisions: unknown[] = []
  let asked = 0
  let lastCheck: unknown
  const call = async (request: {
    method: string
    params: Record<string, unknown>
    wake?: boolean
    personAsked?: boolean
    expectedEnvironmentPairingRevision?: number
  }) => {
    const { method, params, wake, personAsked } = request
    const reply = { id: '1', ok: true, _meta: { runtimeId: environmentId } }
    if (method !== 'status.get') {
      creates.push(params)
      revisions.push(request.expectedEnvironmentPairingRevision)
      return { ...reply, result: { worktree: { id: 'w', path: '/w' } } }
    }
    asked += 1
    lastCheck = { wake, personAsked }
    if (asked <= lostAnswers) {
      throw new Error('Runtime request timed out')
    }
    if (asked === 3) {
      pair(2)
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
    revisions,
    lastCheck
  }
}

// Without both, a crashed WSL host is not started again for the person's create.
const lastCheck = { wake: true, personAsked: true }

it('never takes lost status answers for an older host', async () => {
  expect(await create('lost-twice', 2, RUNTIME_CAPABILITIES)).toEqual({
    outcome: 'created',
    creates: ['claude'],
    // Re-paired while the last check waited: a new device would make a second workspace.
    revisions: [1],
    lastCheck
  })
  expect(await create('lost-always', Infinity, RUNTIME_CAPABILITIES)).toEqual({
    outcome: 'stopped',
    creates: [],
    revisions: [],
    lastCheck
  })
  expect(await create('older', 2, [])).toEqual({
    outcome: 'created',
    creates: ['claude --dangerously-skip-permissions'],
    revisions: [1],
    lastCheck
  })
})

const LOST = { code: 'remote_runtime_unavailable', message: 'closed' }
const UNSENT = { ...LOST, data: { requestSent: false } }
const FAILED = { code: 'runtime_error', message: 'disk full' }

/** One creation retried through each host answer: whether each send could only look it up. */
async function lookups(
  environmentId: string,
  answers: readonly object[],
  capabilities: readonly string[]
): Promise<boolean[]> {
  replaceRuntimeEnvironmentRevisions([{ id: environmentId, createdAt: 1, pairingRevision: 1 }])
  const sent: boolean[] = []
  const call = async ({ method, params }: { method: string; params: Record<string, unknown> }) => {
    const reply = { id: '1', _meta: { runtimeId: environmentId } }
    if (method !== 'status.get') {
      sent.push(params.clientMutationReplayOnly === true)
      return { ...reply, ok: false, error: answers[sent.length - 1] }
    }
    const result = {
      runtimeId: environmentId,
      runtimeProtocolVersion: 3,
      minCompatibleRuntimeClientVersion: 2,
      capabilities
    }
    return { ...reply, ok: true, result }
  }
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
  const delivery: WorktreeCreateDelivery = { mayExist: false }
  for (const _ of answers) {
    await createWorktreeOnRuntimeHost(
      environmentId,
      { repoId: 'r', name: 'n', creationId: 'c' },
      { name: 'n', delivery },
      {}
    ).catch(() => {})
  }
  return sent
}

// A second create here is a second workspace, with a second agent on the same prompt.
it('only looks up a create whose answer was lost, until the host says it failed', async () => {
  const gone = { code: 'retry_not_replayable', message: 'gone' }
  expect(await lookups('lost', [LOST, UNSENT, gone, LOST], RUNTIME_CAPABILITIES)).toEqual([
    false,
    true,
    true,
    true
  ])
  expect(await lookups('failed', [LOST, FAILED, LOST], RUNTIME_CAPABILITIES)).toEqual([
    false,
    true,
    false
  ])
  expect(await lookups('unsent', [UNSENT, FAILED, LOST], RUNTIME_CAPABILITIES)).toEqual([
    false,
    false,
    false
  ])
  expect(await lookups('before-lookups', [LOST, LOST], [])).toEqual([false, false])
})
