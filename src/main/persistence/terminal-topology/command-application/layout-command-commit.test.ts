import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  isPtyOwnedByWorktree,
  readMovedPtysFrom,
  workspaceOfPtyId
} from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import { getDefaultUIState } from '#shared/orca-profiles/constants'
import type { LayoutCommand } from '#shared/workspace-layout/workspace-layout-command-types'
import {
  createAdversarialHarness,
  LOCAL_HOST,
  LOCAL_WS
} from '../../loading-store/profile-writing/durable-mutation-group-commit-adversarial.test-fixture'
import { HeldLayouts } from '../../loading-store/workspace-sessions/held-layouts'
import { addTerminal, fleet, key, leaf } from '../pane-admission/pane-admission-slice.test-fixture'
import type { TerminalTopologyCommitContext } from '../terminal-topology-commit'
import { commitLayoutCommand } from './layout-command-commit'

describe('commitLayoutCommand', () => {
  it('moves the last live chat pane and its records together or rolls everything back', () => {
    const before = fleet()
    const workspace = key(3)
    const moved = leaf(3)
    const anchor = leaf(300)
    addTerminal(before, workspace, 'destination', [anchor], { groupId: 'group-t3' })
    before.tabGroups![workspace]![0]!.tabOrder.unshift('t3')
    const sourceKey = `t3:${moved}`
    const targetKey = `destination:${moved}`
    Object.assign(before.terminalLayoutsByTabId.t3!, {
      chatLeafId: moved,
      ptyIdsByLeafId: { [moved]: 'agent' },
      titlesByLeafId: { [moved]: 'Review' },
      buffersByLeafId: { [moved]: 'history' }
    })
    before.terminalLayoutsByTabId.destination!.ptyIdsByLeafId = { [anchor]: 'shell' }
    before.remoteSessionIdsByTabId = { t3: 'agent', destination: 'shell' }
    before.terminalPtyIncarnationsByPaneKey = { [sourceKey]: 'incarnation' }
    const state: TerminalTopologyCommitContext['state'] = {
      workspaceSession: deepFreeze(before),
      workspaceSessionsByHostId: {},
      ui: { ...getDefaultUIState(), activityClearedAtByPaneKey: { [sourceKey]: 10 } },
      sshRemotePtyLeases: []
    }
    const context: TerminalTopologyCommitContext = {
      state,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      getSession: () => state.workspaceSession,
      markDirty: () => {}
    }
    const command: LayoutCommand = {
      type: 'movePaneToTab',
      workspace,
      tabId: 't3',
      leafId: moved,
      expectedPtyId: 'agent',
      targetTabId: 'destination',
      targetLeafId: anchor,
      side: 'bottom'
    }
    const hosts = [LOCAL_EXECUTION_HOST_ID] as const
    const stale = commitLayoutCommand(hosts, { ...command, expectedPtyId: 'old' }, context)
    expect(stale.value).toEqual({ ok: false, code: 'pty_mismatch' })
    const conflict = structuredClone(before)
    conflict.terminalLayoutsByTabId.destination!.chatLeafId = anchor
    const refused = commitLayoutCommand([...hosts, 'ssh:relay'], command, {
      ...context,
      getSession: (id) => (id === 'ssh:relay' ? conflict : before)
    })
    expect(refused.value).toEqual({ ok: false, code: 'pane_structure_changed' })
    expect(state.workspaceSession).toBe(before)
    expect(state.ui.activityClearedAtByPaneKey).toEqual({ [sourceKey]: 10 })
    const move = commitLayoutCommand(hosts, command, context)
    expect(move.value.ok).toBe(true)
    const after = state.workspaceSession
    expect(after.terminalLayoutsByTabId.t3).toBeUndefined()
    expect(after.tabGroups?.[workspace]?.[0]?.tabOrder).toEqual(['destination'])
    expect(after.terminalLayoutsByTabId.destination).toMatchObject({
      root: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', leafId: anchor },
        second: { type: 'leaf', leafId: moved }
      },
      chatLeafId: moved,
      ptyIdsByLeafId: { [anchor]: 'shell', [moved]: 'agent' },
      titlesByLeafId: { [moved]: 'Review' },
      buffersByLeafId: { [moved]: 'history' }
    })
    expect(after.terminalPtyIncarnationsByPaneKey).toEqual({ [targetKey]: 'incarnation' })
    expect(after.remoteSessionIdsByTabId).toEqual({ destination: 'shell' })
    expect(state.ui.activityClearedAtByPaneKey).toEqual({ [targetKey]: 10 })
    move.rollback?.()
    expect(state.workspaceSession).toBe(before)
    expect(state.ui.activityClearedAtByPaneKey).toEqual({ [sourceKey]: 10 })
  })

  it('saves a terminal moved to another workspace as that workspace’s, so removing the old one spares it', () => {
    const [from, to] = [key(3), key(4)]
    const pane = leaf(3)
    const ptyId = `${from}@@aaaaaaaa`
    const before = fleet()
    before.terminalLayoutsByTabId.t3!.ptyIdsByLeafId = { [pane]: ptyId }
    const state: TerminalTopologyCommitContext['state'] = {
      workspaceSession: deepFreeze(before),
      workspaceSessionsByHostId: {},
      ui: getDefaultUIState(),
      sshRemotePtyLeases: []
    }
    const move = (workspace: string, toWorkspace: string) =>
      commitLayoutCommand(
        [LOCAL_EXECUTION_HOST_ID],
        {
          type: 'moveTabToWorkspace',
          workspace,
          toWorkspace,
          tabs: [{ tabId: 't3', newTabId: 't3', newEntityId: 't3' }]
        },
        {
          state,
          hostIds: () => [LOCAL_EXECUTION_HOST_ID],
          getSession: () => state.workspaceSession,
          markDirty: () => {}
        }
      )
    readMovedPtysFrom(() => [state.workspaceSession])
    try {
      expect(workspaceOfPtyId(ptyId)).toBe(from)
      const moved = move(from, to)
      expect(moved.value.ok).toBe(true)
      expect(state.workspaceSession.terminalLayoutsByTabId.t3?.ptyIdsByLeafId).toEqual({
        [pane]: ptyId
      })
      expect(workspaceOfPtyId(ptyId)).toBe(to)
      expect(isPtyOwnedByWorktree(ptyId, from)).toBe(false)
      moved.rollback?.()
      expect(workspaceOfPtyId(ptyId)).toBe(from)
    } finally {
      readMovedPtysFrom(() => [])
    }
  })
})

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) {
      deepFreeze(child)
    }
  }
  return value
}

describe('a tab move between windows (stage 2 group transfer)', () => {
  // The shared layout stream projects a partition only when its session object changes, so every
  // write, including one carrying an ownership commit, must hand it a new session.
  it('writes a new session and leaves the old one untouched, with its commit inside the write', () => {
    const state: TerminalTopologyCommitContext['state'] = {
      workspaceSession: deepFreeze(fleet()),
      workspaceSessionsByHostId: {},
      ui: getDefaultUIState(),
      sshRemotePtyLeases: []
    }
    const context: TerminalTopologyCommitContext = {
      state,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      getSession: () => state.workspaceSession,
      markDirty: () => {},
      heldLayouts: new HeldLayouts()
    }
    const created = commitLayoutCommand(
      [LOCAL_EXECUTION_HOST_ID],
      { type: 'createTerminalTab', workspace: key(3) },
      context
    )
    expect(created.value.ok).toBe(true)
    const before = deepFreeze(state.workspaceSession)
    const groupId = before.tabGroups?.[key(3)]?.[0]?.id
    expect(groupId).toBeDefined()
    const seen: (readonly string[])[] = []

    const split = commitLayoutCommand(
      [LOCAL_EXECUTION_HOST_ID],
      {
        type: 'splitGroup',
        workspace: key(3),
        tabId: 't3',
        besideGroupId: groupId!,
        direction: 'right'
      },
      context,
      {
        onApplied: (_result, workspace) => {
          seen.push(workspace?.groups.map((g) => g.id) ?? [])
        }
      }
    )

    expect(split.value.ok).toBe(true)
    expect(state.workspaceSession).not.toBe(before)
    expect(state.workspaceSession.tabGroups?.[key(3)]).toHaveLength(2)
    // The commit saw the written layout: the new group beside the old.
    expect(seen).toHaveLength(1)
    expect(seen[0]).toHaveLength(2)
  })

  it('a failed ownership commit vetoes the write: nothing written, the session untouched', () => {
    const state: TerminalTopologyCommitContext['state'] = {
      workspaceSession: deepFreeze(fleet()),
      workspaceSessionsByHostId: {},
      ui: getDefaultUIState(),
      sshRemotePtyLeases: []
    }
    const context: TerminalTopologyCommitContext = {
      state,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      getSession: () => state.workspaceSession,
      markDirty: () => {},
      heldLayouts: new HeldLayouts()
    }
    const before = state.workspaceSession
    let ran = 0

    const vetoed = commitLayoutCommand(
      [LOCAL_EXECUTION_HOST_ID],
      { type: 'createTerminalTab', workspace: key(3) },
      context,
      {
        onApplied: () => {
          ran += 1
          return false
        }
      }
    )

    expect(ran).toBe(1)
    expect(vetoed).toEqual({ value: { ok: false, code: 'group_set_changed' }, persist: false })
    expect(state.workspaceSession).toBe(before)
  })
})

const REMOTE_HOST = toSshExecutionHostId('host-a')
const REMOTE_WS = 'repo-a::/tmp/wt-a-1'

function liveRecord(
  workspace: string,
  pane: { tabId: string; leafId: string },
  overrides: Partial<SleepingAgentSessionRecord> = {}
): SleepingAgentSessionRecord {
  const paneKey = `${pane.tabId}:${pane.leafId}`
  return {
    paneKey,
    tabId: pane.tabId,
    worktreeId: workspace,
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'sess-1', cwd: '/tmp/wt-1' },
    prompt: 'first prompt',
    state: 'working',
    capturedAt: 1_000,
    updatedAt: 1_000,
    terminalTitle: 'Claude',
    connectionId: null,
    origin: 'live',
    ...overrides
  }
}

function liveSleepCommand(workspace: string, record: SleepingAgentSessionRecord): LayoutCommand {
  return {
    type: 'sleep',
    workspace,
    paneKeys: [record.paneKey],
    records: [record],
    recordOnly: true
  }
}

describe('live status sleep record persistence', () => {
  it('saves copies with a new cwd, connection, handle, or unknown field first while status-only edits ride the timer', async () => {
    const harness = await createAdversarialHarness()
    const pane = harness.seedTabs.localTab1
    const paneKey = `${pane.tabId}:${pane.leafId}`
    const initial = liveRecord(LOCAL_WS, pane)

    // First live record for the pane has no prior live record and is saved first.
    const seeded = await harness.store.applyLayoutCommand(liveSleepCommand(LOCAL_WS, initial), [
      LOCAL_HOST
    ])
    expect(seeded).toEqual({ ok: true, result: { slept: [paneKey] } })
    expect(
      harness.readDiskState().workspaceSession.sleepingAgentSessionsByPaneKey?.[paneKey]?.state
    ).toBe('working')
    harness.authority.captures.length = 0

    // Status-only update (including terminalTitle) updates memory and waits for the timed save.
    const statusUpdate: SleepingAgentSessionRecord = {
      ...initial,
      state: 'done',
      prompt: '',
      terminalTitle: 'Claude (done)',
      updatedAt: 2_000,
      capturedAt: 2_000
    }
    const statusResult = await harness.store.applyLayoutCommand(
      liveSleepCommand(LOCAL_WS, statusUpdate),
      [LOCAL_HOST]
    )
    expect(statusResult).toEqual({ ok: true, result: { slept: [paneKey] } })
    const sessionAfterStatus = harness.store.getWorkspaceSession(LOCAL_HOST)
    expect(sessionAfterStatus.sleepingAgentSessionsByPaneKey?.[paneKey]).toEqual(statusUpdate)
    expect(harness.authority.captures).toHaveLength(0)
    expect(
      harness.readDiskState().workspaceSession.sleepingAgentSessionsByPaneKey?.[paneKey]?.state
    ).toBe('working')

    // Identical copy writes nothing and leaves the stored session object untouched.
    const duplicate = await harness.store.applyLayoutCommand(
      liveSleepCommand(LOCAL_WS, { ...statusUpdate }),
      [LOCAL_HOST]
    )
    expect(duplicate).toEqual({ ok: true, result: { slept: [paneKey] } })
    expect(harness.store.getWorkspaceSession(LOCAL_HOST)).toBe(sessionAfterStatus)
    expect(harness.authority.captures).toHaveLength(0)

    // Any field outside the fixed status list must be saved first immediately.
    const withNewCwd: SleepingAgentSessionRecord = {
      ...statusUpdate,
      providerSession: { ...statusUpdate.providerSession, cwd: '/tmp/wt-2' }
    }
    await harness.store.applyLayoutCommand(liveSleepCommand(LOCAL_WS, withNewCwd), [LOCAL_HOST])
    expect(
      harness.readDiskState().workspaceSession.sleepingAgentSessionsByPaneKey?.[paneKey]
        ?.providerSession.cwd
    ).toBe('/tmp/wt-2')

    const withNewConnection: SleepingAgentSessionRecord = {
      ...withNewCwd,
      connectionId: 'ssh-box'
    }
    await harness.store.applyLayoutCommand(liveSleepCommand(LOCAL_WS, withNewConnection), [
      LOCAL_HOST
    ])
    expect(
      harness.readDiskState().workspaceSession.sleepingAgentSessionsByPaneKey?.[paneKey]
        ?.connectionId
    ).toBe('ssh-box')

    const withNewHandle: SleepingAgentSessionRecord = {
      ...withNewConnection,
      terminalHandle: 'handle-9'
    }
    await harness.store.applyLayoutCommand(liveSleepCommand(LOCAL_WS, withNewHandle), [LOCAL_HOST])
    expect(
      harness.readDiskState().workspaceSession.sleepingAgentSessionsByPaneKey?.[paneKey]
        ?.terminalHandle
    ).toBe('handle-9')

    const withFutureField: SleepingAgentSessionRecord & { futureResumeOption: string } = {
      ...withNewHandle,
      futureResumeOption: 'keep-me'
    }
    await harness.store.applyLayoutCommand(liveSleepCommand(LOCAL_WS, withFutureField), [
      LOCAL_HOST
    ])
    expect(
      harness.readDiskState().workspaceSession.sleepingAgentSessionsByPaneKey?.[paneKey]
    ).toMatchObject({ futureResumeOption: 'keep-me' })
  })

  it('fully undoes a failed save-first command when a status edit follows in the same batch or a later one, on local and SSH', async () => {
    const harness = await createAdversarialHarness()
    const targets = [
      { hostId: LOCAL_HOST, workspace: LOCAL_WS, pane: harness.seedTabs.localTab1 },
      { hostId: REMOTE_HOST, workspace: REMOTE_WS, pane: harness.seedTabs.remoteTab1 }
    ] as const

    for (const { hostId, workspace, pane } of targets) {
      const paneKey = `${pane.tabId}:${pane.leafId}`
      const initial = liveRecord(workspace, pane, {
        connectionId: hostId === REMOTE_HOST ? 'host-a' : null
      })
      await harness.store.applyLayoutCommand(liveSleepCommand(workspace, initial), [hostId])

      const readTabTitle = (fromDisk: boolean): string | null | undefined => {
        const session = fromDisk
          ? hostId === LOCAL_HOST
            ? harness.readDiskState().workspaceSession
            : harness.readDiskState().workspaceSessionsByHostId?.[hostId]
          : harness.store.getWorkspaceSession(hostId)
        return session?.tabsByWorktree[workspace]?.find((tab) => tab.id === pane.tabId)?.customTitle
      }
      const readRecordState = (fromDisk: boolean): string | undefined => {
        const session = fromDisk
          ? hostId === LOCAL_HOST
            ? harness.readDiskState().workspaceSession
            : harness.readDiskState().workspaceSessionsByHostId?.[hostId]
          : harness.store.getWorkspaceSession(hostId)
        return session?.sleepingAgentSessionsByPaneKey?.[paneKey]?.state
      }

      // 1. Same batch: save-first rename A + status-only edit B share one failing batch.
      harness.authority.failNextWrite()
      const renameSameBatch = harness.store.applyLayoutCommand(
        {
          type: 'renameTab',
          workspace,
          tabId: pane.tabId,
          kind: 'custom',
          title: 'failed-same-batch'
        },
        [hostId]
      )
      const statusSameBatch = harness.store.applyLayoutCommand(
        liveSleepCommand(workspace, {
          ...initial,
          state: 'done',
          updatedAt: 2_000,
          capturedAt: 2_000
        }),
        [hostId]
      )
      const [renameSameOutcome, statusSameOutcome] = await Promise.allSettled([
        renameSameBatch,
        statusSameBatch
      ])
      expect(renameSameOutcome.status).toBe('rejected')
      expect(statusSameOutcome).toEqual({
        status: 'fulfilled',
        value: { ok: true, result: { slept: [paneKey] } }
      })
      // A is fully undone in memory, while B replayed on the clean state.
      expect(readTabTitle(false)).toBeNull()
      expect(readRecordState(false)).toBe('done')
      await harness.store.flushPendingOrThrowAsync()
      expect(readTabTitle(true)).toBeNull()
      expect(readRecordState(true)).toBe('done')

      // 2. Later batch: status-only edit B arrives while save-first rename A is waiting on disk.
      const gate = harness.pauseWrite()
      harness.authority.failNextWrite()
      const renameLaterBatch = harness.store.applyLayoutCommand(
        {
          type: 'renameTab',
          workspace,
          tabId: pane.tabId,
          kind: 'custom',
          title: 'failed-later-batch'
        },
        [hostId]
      )
      await gate.started.promise
      const statusLaterBatch = harness.store.applyLayoutCommand(
        liveSleepCommand(workspace, {
          ...initial,
          state: 'working',
          updatedAt: 3_000,
          capturedAt: 3_000
        }),
        [hostId]
      )
      gate.finish.resolve()
      const [renameLaterOutcome, statusLaterOutcome] = await Promise.allSettled([
        renameLaterBatch,
        statusLaterBatch
      ])
      expect(renameLaterOutcome.status).toBe('rejected')
      expect(statusLaterOutcome).toEqual({
        status: 'fulfilled',
        value: { ok: true, result: { slept: [paneKey] } }
      })
      expect(readTabTitle(false)).toBeNull()
      expect(readRecordState(false)).toBe('working')
      await harness.store.flushPendingOrThrowAsync()
      expect(readTabTitle(true)).toBeNull()
      expect(readRecordState(true)).toBe('working')
    }
  })
})
