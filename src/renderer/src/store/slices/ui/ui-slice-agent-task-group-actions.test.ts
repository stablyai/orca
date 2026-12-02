import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import { createAgentTaskGroupActions } from './ui-slice-agent-task-group-actions'
import { selectWorkspaceAgentTaskGroups } from './agent-task-group-source'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { UISliceGet, UISliceSet } from './ui-slice-contract'

const HOST = 'local' as const

function fakeState(fields: Record<string, unknown>): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the actions read only the fields given here.
  return fields as unknown as AppState
}
const WORKTREE = 'repo-1::/work/courses'

function harness(options: {
  listed: boolean
  hostSaves: boolean | (() => boolean)
  showsBeforeRefusing?: boolean
  /** Holds each refusal until the test releases it, so refusals can settle out of order. */
  heldRefusals?: (() => void)[]
}) {
  const updateWorktreeMeta = vi.fn(
    async (_id: string, updates: Record<string, unknown>, _options?: unknown) => {
      const saves =
        typeof options.hostSaves === 'function' ? options.hostSaves() : options.hostSaves
      if (!saves) {
        if (options.showsBeforeRefusing) {
          // Like the meta update: the row shows the change until the host's refusal reverts it.
          const listed = state.worktreesByRepo
          state.worktreesByRepo = { 'repo-1': [{ ...listed['repo-1'][0], ...updates }] }
          await Promise.resolve()
          state.worktreesByRepo = listed
        }
        const held = options.heldRefusals
        if (held) {
          await new Promise<void>((release) => held.push(release))
        }
        return { ok: false as const, error: 'old host' }
      }
      // Mirrors the meta update's optimistic write onto the listed row.
      const row = state.worktreesByRepo['repo-1'][0]
      state.worktreesByRepo = { 'repo-1': [{ ...row, ...updates }] }
      return { ok: true as const }
    }
  )
  let state = fakeState({
    agentTaskGroupsByWorkspace: {},
    worktreesByRepo: options.listed
      ? { 'repo-1': [{ id: WORKTREE, repoId: 'repo-1', hostId: HOST }] }
      : {},
    updateWorktreeMeta
  })
  const set: UISliceSet = (
    partial: AppState | Partial<AppState> | ((s: AppState) => AppState | Partial<AppState>)
  ) => {
    state = { ...state, ...(typeof partial === 'function' ? partial(state) : partial) }
  }
  const get: UISliceGet = () => state
  const actions = createAgentTaskGroupActions(set, get)
  return {
    actions,
    updateWorktreeMeta,
    groups: () => selectWorkspaceAgentTaskGroups(state, WORKTREE, HOST),
    deviceGroups: () => state.agentTaskGroupsByWorkspace
  }
}

const KEY = composeWorktreeHostIdentity(HOST, WORKTREE)

describe('task groups kept with the workspace on its host', () => {
  it("saves a listed git workspace's groups with its host, not on this device", async () => {
    const h = harness({ listed: true, hostSaves: true })
    const id = h.actions.createAgentTaskGroup(KEY, 'stage4', null)
    await vi.waitFor(() => expect(h.updateWorktreeMeta).toHaveBeenCalledTimes(1))
    const [worktreeId, updates, options] = h.updateWorktreeMeta.mock.calls[0]
    expect(worktreeId).toBe(WORKTREE)
    expect(options).toEqual({ executionHostId: HOST })
    expect(updates).toMatchObject({ agentTaskGroups: { groups: [{ id, name: 'stage4' }] } })
    expect(h.groups()?.groups.map((group) => group.name)).toEqual(['stage4'])
    expect(h.deviceGroups()).toEqual({})
  })

  it('keeps groups on this device when the host is too old to hold them', async () => {
    const h = harness({ listed: true, hostSaves: false })
    h.actions.createAgentTaskGroup(KEY, 'stage4', null)
    await vi.waitFor(() => expect(h.deviceGroups()[KEY]?.groups).toHaveLength(1))
  })

  it('keeps rapid edits on this device when an old host refuses each of them', async () => {
    const h = harness({ listed: true, hostSaves: false, showsBeforeRefusing: true })
    h.actions.createAgentTaskGroup(KEY, 'stage4', null)
    h.actions.createAgentTaskGroup(KEY, 'stage5', null)
    await vi.waitFor(() => expect(h.updateWorktreeMeta).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(h.deviceGroups()[KEY]?.groups.map((group) => group.name)).toEqual(['stage4', 'stage5'])
    )
  })

  it('does not restore an older refused edit over a newer one', async () => {
    const heldRefusals: (() => void)[] = []
    const h = harness({ listed: true, hostSaves: false, showsBeforeRefusing: true, heldRefusals })
    h.actions.createAgentTaskGroup(KEY, 'stage4', null)
    h.actions.createAgentTaskGroup(KEY, 'stage5', null)
    await vi.waitFor(() => expect(heldRefusals).toHaveLength(2))

    heldRefusals[1]()
    await vi.waitFor(() => expect(h.deviceGroups()[KEY]?.groups).toHaveLength(2))
    heldRefusals[0]()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(h.deviceGroups()[KEY]?.groups.map((group) => group.name)).toEqual(['stage4', 'stage5'])
  })

  it('reports a created group only once the host or this device keeps it', async () => {
    let hostSaves = true
    const h = harness({ listed: true, hostSaves: () => hostSaves })
    const first = await h.actions.createAgentTaskGroupWhenSaved(KEY, 'stage4', null)
    expect(first).toBe(h.groups()?.groups[0]?.id)

    // This host keeps groups, so a refused create is kept nowhere and reports no id.
    hostSaves = false
    await expect(h.actions.createAgentTaskGroupWhenSaved(KEY, 'stage5', null)).resolves.toBeNull()
  })

  it('keeps groups on this device for a workspace no host lists', () => {
    const h = harness({ listed: false, hostSaves: true })
    h.actions.createAgentTaskGroup(KEY, 'stage4', null)
    expect(h.updateWorktreeMeta).not.toHaveBeenCalled()
    expect(h.groups()?.groups.map((group) => group.name)).toEqual(['stage4'])
  })
})
