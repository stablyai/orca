import { describe, expect, it, vi } from 'vitest'
import { agentHookRuntimeDeps } from '../../../agent-hooks/runtime/agent-hook-runtime-deps'
import { AgentHookServer, agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import {
  setupTerminals,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'

/** A tab split in two, each pane running its own codex conversation. */
async function splitAgentPanes() {
  const server = new AgentHookServer()
  const deps = agentHookRuntimeDeps(server, { read: () => ({ kind: 'unobserved' }) }, () => ({}))
  const retireUserClosedPaneResume = vi.fn(deps.retireUserClosedPaneResume)
  const { runtime, terminals, showInWindow } = await setupTerminals(1, {
    ...deps,
    retireUserClosedPaneResume
  })
  const sibling = terminals[0]!
  const split = await runtime.splitTerminal(sibling.handle, { direction: 'horizontal' })
  await showInWindow(split.tabId)
  const leafId = split.leafId!
  const paneKey = `${split.tabId}:${leafId}`
  const legacy = `${split.tabId}:1`
  server.registerPaneKeyAlias(legacy, paneKey)
  for (const [key, id] of [
    [sibling.paneKey!, 'keep'],
    [paneKey, 'closed']
  ] as const) {
    server.recordLaunchResumeIdentity({
      paneKey: key,
      worktreeId: WORKTREE_ID,
      agentType: 'codex',
      providerSession: { key: 'session_id', id },
      launchedAt: 1_000
    })
  }
  // A plain status clear leaves a window's saved resume intact. Only a stamped
  // retirement names the conversation that the window must no longer wake.
  const retired = new Map<string, string>()
  server.setPaneStatusClearListener((event) => {
    if ('refusedResume' in event && event.refusedResume?.expectedStatus) {
      retired.set(event.paneKey, event.refusedResume.providerSession.id)
    }
  })
  const ptyId = runtime.getLivePtyIdForPaneKey(paneKey)
  if (!ptyId) {
    throw new Error('the split pane runs no terminal')
  }
  const windowClose = {
    type: 'closePane',
    workspace: WORKTREE_ID,
    tabId: split.tabId,
    leafId
  } as const
  const closeFromWindow = () => runtime.applyLayoutCommand(windowClose)
  // The window's layout.apply, whose own close effects stop the PTYs main bound.
  const closeThroughLayoutApply = () =>
    runtime.splitWorkspaces.applyClient(windowClose, undefined, undefined)
  return {
    runtime,
    split,
    paneKey,
    legacy,
    ptyId,
    retired,
    retireUserClosedPaneResume,
    closeFromWindow,
    closeThroughLayoutApply
  }
}

describe("a user's split-pane close retires only that pane's conversation", () => {
  it.each(['closeFromWindow', 'closeThroughLayoutApply'] as const)(
    'from the desktop window, whose close carries no user mark (%s)',
    async (entry) => {
      const panes = await splitAgentPanes()
      const { paneKey, legacy, retired } = panes
      expect(await panes[entry]()).toMatchObject({ ok: true })
      expect(retired).toEqual(
        new Map([
          [paneKey, 'closed'],
          [legacy, 'closed']
        ])
      )
    }
  )

  it.each(['reversible', 'replaced'] as const)(
    'but not while main stops its terminal on purpose (%s)',
    async (kind) => {
      const { runtime, ptyId, retired, retireUserClosedPaneResume, closeFromWindow } =
        await splitAgentPanes()
      runtime.intentionalPtyStops.mark(ptyId, kind, null)
      expect(await closeFromWindow()).toMatchObject({ ok: true })
      expect(retireUserClosedPaneResume).not.toHaveBeenCalled()
      expect(retired.size).toBe(0)
    }
  )

  it('and sleep and wake of the split keep its conversation to resume', async () => {
    const { runtime, split, paneKey, retired, retireUserClosedPaneResume } = await splitAgentPanes()
    const record = {
      paneKey,
      tabId: split.tabId,
      worktreeId: WORKTREE_ID,
      agent: 'codex' as const,
      providerSession: { key: 'session_id' as const, id: 'closed' },
      prompt: 'resume task',
      state: 'waiting' as const,
      capturedAt: 1,
      updatedAt: 1
    }
    const pane = { workspace: WORKTREE_ID, tabId: split.tabId, paneKeys: [paneKey] }
    expect(await runtime.applyLayoutCommand({ type: 'sleep', ...pane, records: [record] })).toEqual(
      expect.objectContaining({ ok: true })
    )
    const woke = await runtime.applyLayoutCommand({ type: 'wake', ...pane })
    expect(woke).toMatchObject({ ok: true, result: { woken: [paneKey] } })
    expect(retireUserClosedPaneResume).not.toHaveBeenCalled()
    expect(retired.size).toBe(0)
  })
})

it("a stale close of a moved pane's old address keeps the moved agent's status", async () => {
  const deps = agentHookRuntimeDeps(
    agentHookServer,
    { read: () => ({ kind: 'unobserved' }) },
    () => ({})
  )
  const { runtime, terminals } = await setupTerminals(1, deps)
  const split = await runtime.splitTerminal(terminals[0]!.handle, { direction: 'horizontal' })
  const pane = { workspace: WORKTREE_ID, tabId: split.tabId, leafId: split.leafId! }
  const paneKey = `${pane.tabId}:${pane.leafId}`
  agentHookServer.ingestTerminalStatus({
    paneKey,
    tabId: pane.tabId,
    worktreeId: WORKTREE_ID,
    payload: { state: 'working', prompt: 'go', agentType: 'codex' }
  })
  const agentPanes = () => agentHookServer.getStatusSnapshot().map((row) => row.paneKey)
  expect(agentPanes()).toEqual([paneKey])

  const ptyId = runtime.getLivePtyIdForPaneKey(paneKey)
  const moved = await runtime.applyLayoutCommand({
    type: 'movePaneToNewTab',
    ...pane,
    windowDetach: { ptyId }
  })
  if (!moved.ok || !moved.result.tabId) {
    throw new Error('the pane was not moved')
  }
  const movedKey = `${moved.result.tabId}:${pane.leafId}`
  expect(movedKey).not.toBe(paneKey)
  expect(agentPanes()).toEqual([movedKey])

  const staleClose = await runtime.applyLayoutCommand({ type: 'closePane', ...pane })
  expect(staleClose).toMatchObject({ ok: true, result: { alreadyClosed: true } })
  expect(agentPanes()).toEqual([movedKey])
  agentHookServer.stop()
})

it.each(['visible', 'dismissed'] as const)(
  'closing a %s sleeping split leaves no saved status row',
  async (visibility) => {
    const server = new AgentHookServer()
    const deps = agentHookRuntimeDeps(server, { read: () => ({ kind: 'unobserved' }) }, () => ({}))
    const { runtime, terminals } = await setupTerminals(1, deps)
    const sibling = terminals[0]!
    const split = await runtime.splitTerminal(sibling.handle, { direction: 'horizontal' })
    const leafId = split.leafId!
    const paneKey = `${split.tabId}:${leafId}`
    const ptyId = runtime.getLivePtyIdForPaneKey(paneKey)
    if (!ptyId) {
      throw new Error('the split pane runs no terminal')
    }
    for (const [key, id] of [
      [sibling.paneKey!, 'keep'],
      [paneKey, 'sleep']
    ] as const) {
      server.recordLaunchResumeIdentity({
        paneKey: key,
        worktreeId: WORKTREE_ID,
        agentType: 'claude',
        providerSession: { key: 'session_id', id },
        launchedAt: 1_000
      })
    }
    server.setTerminalPaneLifecycle({
      ownsProcess: () => true,
      isStopping: () => false,
      isReversibleStop: () => true,
      isPlaced: () => true
    })
    expect(server.settleTerminalPaneSleep(paneKey, ptyId)).toBe(true)
    if (visibility === 'dismissed') {
      server.dropStatusEntry(paneKey)
      expect(server.getPublicStatusSnapshotForPane(paneKey)).toEqual([])
    }
    expect(server.paneAgentIdentity(paneKey)?.status.paneSleep).toEqual({ ptyId })
    const sleepRecord = {
      paneKey,
      tabId: split.tabId,
      worktreeId: WORKTREE_ID,
      agent: 'claude' as const,
      providerSession: { key: 'session_id' as const, id: 'sleep' },
      prompt: 'task',
      state: 'done' as const,
      capturedAt: 1,
      updatedAt: 1
    }
    expect(
      await runtime.applyLayoutCommand({
        type: 'sleep',
        workspace: WORKTREE_ID,
        tabId: split.tabId,
        paneKeys: [paneKey],
        records: [sleepRecord]
      })
    ).toMatchObject({ ok: true })

    expect(
      await runtime.applyLayoutCommand({
        type: 'closePane',
        workspace: WORKTREE_ID,
        tabId: split.tabId,
        leafId
      })
    ).toMatchObject({ ok: true })
    expect(server.getStatusSnapshot().map((row) => row.paneKey)).toEqual([sibling.paneKey!])
    expect(server.paneAgentIdentity(paneKey)).toBeNull()
    server.stop()
  }
)
