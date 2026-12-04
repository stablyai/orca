import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import { createAgentTaskGroupActions } from './ui-slice-agent-task-group-actions'
import { selectWorkspaceAgentTaskGroups } from './agent-task-group-source'
import { moveDeviceAgentTaskGroupsToHosts } from './agent-task-group-host-move'
import { agentTaskGroupsSavedOnHostAt } from './agent-task-group-host-write'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { UISliceGet, UISliceSet } from './ui-slice-contract'

const HOST = 'local' as const

/** Each offer of this device's groups to the host, held until the test answers it. */
type HostAnswer = (answer: { groups: unknown } | null) => void
const offers = vi.hoisted((): { sent: unknown[]; answer: HostAnswer[] } => ({
  sent: [],
  answer: []
}))
vi.mock('./agent-task-group-host-offer', () => ({
  offerAgentTaskGroupsToHost: (_state: unknown, _key: string, groups: unknown) => {
    offers.sent.push(groups)
    return new Promise((resolve) => offers.answer.push(resolve))
  }
}))

function fakeState(fields: Record<string, unknown>): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the actions read only the fields given here.
  return fields as unknown as AppState
}
const WORKTREE = 'repo-1::/work/app'

function harness(options: {
  listed: boolean
  hostSaves: boolean | (() => boolean)
  showsBeforeRefusing?: boolean
  /** Holds each refusal until the test releases it, so refusals can settle out of order. */
  heldRefusals?: (() => void)[]
  /** A refusal leaves the optimistic row until the test runs the late refetch queued here. */
  lateRefetches?: (() => void)[]
  deviceGroups?: AppState['agentTaskGroupsByWorkspace']
  /** The workspace's id; each move test needs its own, since a workspace is offered once. */
  worktree?: string
}) {
  const worktree = options.worktree ?? WORKTREE
  const updateWorktreeMeta = vi.fn(
    async (_id: string, updates: Record<string, unknown>, _options?: unknown) => {
      const saves =
        typeof options.hostSaves === 'function' ? options.hostSaves() : options.hostSaves
      if (!saves) {
        const late = options.lateRefetches
        if (late) {
          const row = state.worktreesByRepo['repo-1'][0]
          state.worktreesByRepo = { 'repo-1': [{ ...row, ...updates }] }
          late.push(() => {
            // The host never stored the refused set, so its refetched row has none.
            state.worktreesByRepo = hostRows
          })
          return { ok: false as const, error: 'old host' }
        }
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
    agentTaskGroupsByWorkspace: options.deviceGroups ?? {},
    detectedWorktreesByRepo: {},
    worktreesByRepo: options.listed
      ? { 'repo-1': [{ id: worktree, repoId: 'repo-1', hostId: HOST }] }
      : {},
    updateWorktreeMeta
  })
  const hostRows = state.worktreesByRepo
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
    groups: () => selectWorkspaceAgentTaskGroups(state, worktree, HOST),
    deviceGroups: () => state.agentTaskGroupsByWorkspace,
    store: { getState: get, setState: set }
  }
}

const names = (groups: { groups: { name: string }[] } | undefined): string[] =>
  groups?.groups.map((group) => group.name) ?? []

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

  it('sends a newer edit only once the older refusal settles, and keeps the newer one', async () => {
    const heldRefusals: (() => void)[] = []
    const h = harness({ listed: true, hostSaves: false, showsBeforeRefusing: true, heldRefusals })
    h.actions.createAgentTaskGroup(KEY, 'stage4', null)
    h.actions.createAgentTaskGroup(KEY, 'stage5', null)
    await vi.waitFor(() => expect(heldRefusals).toHaveLength(1))
    expect(h.updateWorktreeMeta).toHaveBeenCalledTimes(1)

    heldRefusals[0]()
    await vi.waitFor(() => expect(heldRefusals).toHaveLength(2))
    // The older refusal never stands in for the newer edit, which still waits for its own answer.
    expect(h.deviceGroups()[KEY]).toBeUndefined()
    heldRefusals[1]()

    await vi.waitFor(() => expect(names(h.deviceGroups()[KEY])).toEqual(['stage4', 'stage5']))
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

  it('keeps refused edits on this device while a refusal has not refreshed the row yet', async () => {
    const lateRefetches: (() => void)[] = []
    const h = harness({ listed: true, hostSaves: false, lateRefetches })
    await h.actions.createAgentTaskGroupWhenSaved(KEY, 'stage4', null)
    await h.actions.createAgentTaskGroupWhenSaved(KEY, 'stage5', null)
    await h.actions.createAgentTaskGroupWhenSaved(KEY, 'stage6', null)
    expect(names(h.deviceGroups()[KEY])).toEqual(['stage4', 'stage5', 'stage6'])

    for (const refetch of lateRefetches) {
      refetch()
    }
    expect(names(h.groups())).toEqual(['stage4', 'stage5', 'stage6'])
  })

  it('sends an edit only after the move of this device groups to the host settles', async () => {
    const moved = { groups: [{ id: 'm', name: 'moved', createdAt: 0 }], groupIdByTabId: {} }
    const h = harness({ listed: true, hostSaves: true, deviceGroups: { [KEY]: moved } })
    offers.answer.length = 0
    moveDeviceAgentTaskGroupsToHosts(h.store)
    expect(offers.answer).toHaveLength(1)

    h.actions.createAgentTaskGroup(KEY, 'added', null)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.updateWorktreeMeta).not.toHaveBeenCalled()

    // The host had no set, so it kept the moved one.
    const savedBefore = agentTaskGroupsSavedOnHostAt(KEY) ?? -1
    offers.answer[0]({ groups: moved })
    // Recorded as a confirmed save, so a listing that began before it keeps the moved groups.
    await vi.waitFor(() =>
      expect(agentTaskGroupsSavedOnHostAt(KEY) ?? -1).toBeGreaterThan(savedBefore)
    )
    await vi.waitFor(() => expect(h.updateWorktreeMeta).toHaveBeenCalledTimes(1))
    const [, updates] = h.updateWorktreeMeta.mock.calls[0]
    expect(updates.agentTaskGroups).toMatchObject({
      groups: [{ name: 'moved' }, { name: 'added' }]
    })
    await vi.waitFor(() => expect(names(h.groups())).toEqual(['moved', 'added']))
    expect(h.deviceGroups()).toEqual({})
  })

  it("shows the set another device saved when the host keeps it over this device's move", async () => {
    const older = { groups: [{ id: 'o', name: 'device copy', createdAt: 0 }], groupIdByTabId: {} }
    const elsewhere = {
      groups: [{ id: 'e', name: 'saved elsewhere', createdAt: 1 }],
      groupIdByTabId: {}
    }
    const worktree = 'repo-1::/work/other'
    const key = composeWorktreeHostIdentity(HOST, worktree)
    const h = harness({ listed: true, hostSaves: true, deviceGroups: { [key]: older }, worktree })
    offers.answer.length = 0
    moveDeviceAgentTaskGroupsToHosts(h.store)
    offers.answer[0]({ groups: elsewhere })
    await vi.waitFor(() => expect(names(h.groups())).toEqual(['saved elsewhere']))
    expect(h.deviceGroups()).toEqual({})

    // A later edit here builds on the host's set, not on the older copy.
    h.actions.createAgentTaskGroup(key, 'added', null)
    await vi.waitFor(() => expect(names(h.groups())).toEqual(['saved elsewhere', 'added']))
  })

  it('answers an edit made alongside a saved one only with its own outcome', async () => {
    const answers = [true, false]
    const h = harness({ listed: true, hostSaves: () => answers.shift() ?? false })
    const saved = h.actions.createAgentTaskGroupWhenSaved(KEY, 'stage4', null)
    const refused = h.actions.createAgentTaskGroupWhenSaved(KEY, 'stage5', null)

    await expect(saved).resolves.toBe(h.groups()?.groups[0]?.id)
    // The host keeps groups, so the refused edit is not reported as kept on this device.
    await expect(refused).resolves.toBeNull()
    expect(h.deviceGroups()).toEqual({})
  })

  it('keeps the device copy when the row shows a set the host has not confirmed', async () => {
    const worktree = 'repo-1::/work/remount'
    const key = composeWorktreeHostIdentity(HOST, worktree)
    const refused = {
      groups: [{ id: 'r', name: 'refused edit', createdAt: 0 }],
      groupIdByTabId: {}
    }
    const h = harness({ listed: true, hostSaves: true, deviceGroups: { [key]: refused }, worktree })
    // The row still shows the refused edit until the refusal's refetch lands.
    h.store.setState((s) => ({
      worktreesByRepo: {
        'repo-1': [{ ...s.worktreesByRepo['repo-1'][0], agentTaskGroups: refused }]
      }
    }))
    offers.answer.length = 0
    moveDeviceAgentTaskGroupsToHosts(h.store)
    expect(h.deviceGroups()[key]).toBe(refused)

    // The host cannot hold groups, so the copy stays and a later call offers it again.
    offers.answer[0](null)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.deviceGroups()[key]).toBe(refused)
  })

  it('keeps a refused edit when the move runs before the refusal refetch lands', async () => {
    const worktree = 'repo-1::/work/late-refetch'
    const key = composeWorktreeHostIdentity(HOST, worktree)
    const lateRefetches: (() => void)[] = []
    const h = harness({ listed: true, hostSaves: false, lateRefetches, worktree })
    await h.actions.createAgentTaskGroupWhenSaved(key, 'refused edit', null)
    expect(names(h.deviceGroups()[key])).toEqual(['refused edit'])

    // The row still shows the refused edit, so only the host's answer can drop the device copy.
    offers.answer.length = 0
    moveDeviceAgentTaskGroupsToHosts(h.store)
    expect(offers.answer).toHaveLength(1)
    offers.answer[0](null)
    await new Promise((resolve) => setTimeout(resolve, 0))

    for (const refetch of lateRefetches) {
      refetch()
    }
    expect(names(h.deviceGroups()[key])).toEqual(['refused edit'])
    expect(names(h.groups())).toEqual(['refused edit'])
  })

  it('reports a refused edit after the host answered the move, without hiding it on the device', async () => {
    const worktree = 'repo-1::/work/confirmed-by-move'
    const key = composeWorktreeHostIdentity(HOST, worktree)
    const h = harness({ listed: true, hostSaves: false, worktree })
    // Refused before the move: recorded as a host that keeps no groups, so kept on this device.
    await expect(
      h.actions.createAgentTaskGroupWhenSaved(key, 'first', null)
    ).resolves.not.toBeNull()
    const kept = h.deviceGroups()[key]
    expect(names(kept)).toEqual(['first'])

    offers.answer.length = 0
    moveDeviceAgentTaskGroupsToHosts(h.store)
    offers.answer[0]({ groups: kept })
    await vi.waitFor(() => expect(h.deviceGroups()).toEqual({}))

    // The host answered with its set, so a later refusal is reported, not stored out of sight.
    await expect(h.actions.createAgentTaskGroupWhenSaved(key, 'second', null)).resolves.toBeNull()
    expect(h.deviceGroups()).toEqual({})
    expect(names(h.groups())).toEqual(['first'])
  })

  it('reports no id for a create refused once the move settles', async () => {
    const worktree = 'repo-1::/work/deferred'
    const key = composeWorktreeHostIdentity(HOST, worktree)
    const moved = { groups: [{ id: 'm', name: 'moved', createdAt: 0 }], groupIdByTabId: {} }
    const h = harness({ listed: true, hostSaves: true, deviceGroups: { [key]: moved }, worktree })
    offers.answer.length = 0
    moveDeviceAgentTaskGroupsToHosts(h.store)
    // A blank name changes nothing, the same answer a full workspace gives.
    const created = h.actions.createAgentTaskGroupWhenSaved(key, '   ', null)
    offers.answer[0]({ groups: moved })
    await expect(created).resolves.toBeNull()
  })

  it('builds an edit made while a write is pending on the queued set, not on a refetched row', async () => {
    const heldRefusals: (() => void)[] = []
    // The row never shows the pending sets, as after a refused write's refetch resets it.
    const h = harness({
      listed: true,
      hostSaves: false,
      heldRefusals,
      worktree: 'repo-1::/work/pending'
    })
    const key = composeWorktreeHostIdentity(HOST, 'repo-1::/work/pending')
    h.actions.createAgentTaskGroup(key, 'stage4', null)
    await vi.waitFor(() => expect(heldRefusals).toHaveLength(1))
    h.actions.createAgentTaskGroup(key, 'stage5', null)
    h.actions.createAgentTaskGroup(key, 'stage6', null)

    heldRefusals[0]()
    await vi.waitFor(() => expect(heldRefusals).toHaveLength(2))
    const [, updates] = h.updateWorktreeMeta.mock.calls[1]
    expect(updates.agentTaskGroups).toMatchObject({
      groups: [{ name: 'stage4' }, { name: 'stage5' }, { name: 'stage6' }]
    })
    heldRefusals[1]()
  })

  it('keeps groups on this device for a workspace no host lists', () => {
    const h = harness({ listed: false, hostSaves: true })
    h.actions.createAgentTaskGroup(KEY, 'stage4', null)
    expect(h.updateWorktreeMeta).not.toHaveBeenCalled()
    expect(h.groups()?.groups.map((group) => group.name)).toEqual(['stage4'])
  })
})
