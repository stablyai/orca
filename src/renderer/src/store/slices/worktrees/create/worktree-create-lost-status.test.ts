import { afterEach, expect, it, vi } from 'vitest'
import { RUNTIME_CAPABILITIES } from '#shared/remote-runtime/protocol/protocol-version'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createWorktreeOnRuntimeHost } from './host-planned-agent-launch'
import type { WorktreeCreateAttempt, WorktreeCreateDelivery } from './worktree-create-payload'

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

type StoreReads = Pick<WorktreeCreateAttempt, 'parentWorkspace'> & { nestWorkspaces?: boolean }

/** One creation retried through each host answer, reading the store afresh each time: what was sent. */
async function sends(
  environmentId: string,
  answers: readonly object[],
  capabilities: readonly string[],
  reads: readonly StoreReads[] = []
): Promise<Record<string, unknown>[]> {
  replaceRuntimeEnvironmentRevisions([{ id: environmentId, createdAt: 1, pairingRevision: 1 }])
  const sent: Record<string, unknown>[] = []
  const call = async ({ method, params }: { method: string; params: Record<string, unknown> }) => {
    const reply = { id: '1', _meta: { runtimeId: environmentId } }
    if (method !== 'status.get') {
      sent.push(params)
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
  for (let retry = 0; sent.length < answers.length; retry += 1) {
    const { parentWorkspace, ...settings } = reads[retry] ?? {}
    await createWorktreeOnRuntimeHost(
      environmentId,
      { repoId: 'r', name: 'n', creationId: 'c' },
      { name: 'n', parentWorkspace, delivery },
      settings
    ).catch(() => {})
  }
  return sent
}

const lookups = async (...args: Parameters<typeof sends>): Promise<boolean[]> =>
  (await sends(...args)).map((params) => params.clientMutationReplayOnly === true)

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

// The host takes a changed parent or setting for another create, and makes a second workspace.
it('repeats the parent and settings a lost create was sent with', async () => {
  const then = { parentWorkspace: 'worktree:r::/p', nestWorkspaces: true } as const
  const now = { nestWorkspaces: false }
  const asked = (sent: Record<string, unknown>[]) =>
    sent.map(({ parentWorkspace, nestWorkspaces }) => ({ parentWorkspace, nestWorkspaces }))
  expect(asked(await sends('older', [LOST, LOST], [], [then, now]))).toEqual([then, then])
  // A current host owns the setting, so only the parent goes out.
  const { parentWorkspace } = then
  expect(asked(await sends('current', [LOST, LOST], RUNTIME_CAPABILITIES, [then, now]))).toEqual([
    { parentWorkspace, nestWorkspaces: undefined },
    { parentWorkspace, nestWorkspaces: undefined }
  ])
  const refused = { code: 'LINEAGE_PARENT_NOT_FOUND', message: 'gone' }
  expect(asked(await sends('refused', [LOST, refused, LOST], [], [then, now]))).toEqual([
    then,
    then,
    { parentWorkspace: undefined, nestWorkspaces: false }
  ])
  expect(asked(await sends('failed-first', [FAILED, LOST], [], [then, now]))).toEqual([
    then,
    { parentWorkspace: undefined, nestWorkspaces: false }
  ])
})
