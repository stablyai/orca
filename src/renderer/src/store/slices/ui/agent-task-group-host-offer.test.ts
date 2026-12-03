import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'

type OwnerTarget = { kind: 'local' } | { kind: 'environment'; environmentId: string }
const owner = vi.hoisted((): { target: OwnerTarget } => ({ target: { kind: 'local' } }))
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  capability: vi.fn(async () => {})
}))
vi.mock('../worktrees/listing/worktree-owner-target', () => ({
  runtimeTargetForWorktreeOwner: () => owner.target
}))
vi.mock('../../../runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))
vi.mock('../../../runtime/rpc/compatibility/runtime-capability-proof', () => ({
  assertRuntimeEnvironmentCapability: mocks.capability
}))

const { offerAgentTaskGroupsToHost } = await import('./agent-task-group-host-offer')

const WORKTREE = 'repo-1::/work/app'
const DEVICE = { groups: [{ id: 'd', name: 'device copy', createdAt: 0 }], groupIdByTabId: {} }
const HOST_SET = {
  groups: [{ id: 'h', name: 'saved elsewhere', createdAt: 1 }],
  groupIdByTabId: {}
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the offer reads only the listed rows.
const state = { worktreesByRepo: {} } as unknown as AppState
const updateMeta = vi.fn()

beforeEach(() => {
  vi.stubGlobal('window', { api: { worktrees: { updateMeta } } })
  updateMeta.mockReset()
  mocks.rpc.mockReset()
  mocks.capability.mockClear()
})
afterEach(() => vi.unstubAllGlobals())

describe('offering this device task groups to the host', () => {
  it('asks this computer to keep any set it already has, and answers with the set it kept', async () => {
    owner.target = { kind: 'local' }
    updateMeta.mockResolvedValue({ agentTaskGroups: HOST_SET })
    const answer = await offerAgentTaskGroupsToHost(
      state,
      composeWorktreeHostIdentity('local', WORKTREE),
      DEVICE
    )
    expect(updateMeta).toHaveBeenCalledWith({
      worktreeId: WORKTREE,
      executionHostId: 'local',
      updates: { agentTaskGroups: DEVICE, agentTaskGroupsUnlessSet: true }
    })
    expect(answer).toEqual({ groups: HOST_SET })
  })

  it('answers null when this computer did not save the write', async () => {
    owner.target = { kind: 'local' }
    updateMeta.mockResolvedValue(null)
    await expect(
      offerAgentTaskGroupsToHost(state, composeWorktreeHostIdentity('local', WORKTREE), DEVICE)
    ).resolves.toBeNull()
  })

  it('sends the condition to a paired host that keeps groups', async () => {
    owner.target = { kind: 'environment', environmentId: 'env-1' }
    mocks.rpc.mockResolvedValue({ worktree: { agentTaskGroups: HOST_SET } })
    const answer = await offerAgentTaskGroupsToHost(
      state,
      composeWorktreeHostIdentity('local', WORKTREE),
      DEVICE
    )
    expect(mocks.capability).toHaveBeenCalledTimes(1)
    const [, method, params] = mocks.rpc.mock.calls[0]
    expect(method).toBe('worktree.set')
    expect(params).toMatchObject({ agentTaskGroups: DEVICE, agentTaskGroupsUnlessSet: true })
    expect(answer).toEqual({ groups: HOST_SET })
  })

  it('offers nothing to a paired host too old to keep groups', async () => {
    owner.target = { kind: 'environment', environmentId: 'env-1' }
    mocks.capability.mockRejectedValueOnce(new Error('update the host'))
    await expect(
      offerAgentTaskGroupsToHost(state, composeWorktreeHostIdentity('local', WORKTREE), DEVICE)
    ).rejects.toThrow('update the host')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
})
