// A teammate's own terminals in a shared agent's Home: their workspace-wide acts take their own list,
// and nothing their terminals do (bells, finished agents, sizes) reaches the owner. Through the real
// dispatcher, runtime and record store; the host's PTY daemon is the only stand-in.
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { buildBody, postHookEvent } from '../../agent-hooks/server/testing/server.test-fixtures'
import { projectPluginAgentStatusChangedPayload } from '../../plugins/events/plugin-agent-status-event'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  countNeedsYouForBadge,
  subscribeNeedsYouBadgeChanges,
  WaitingPanesTracker
} from '../../runtime/push/needs-you-badge-count'
import type { PtyLayoutTarget } from '../../runtime/terminal/layout/terminal-layout-state'
import { B, C, O, rig, settleTeammateRig, SCOPE, TEAMMATE } from './teammate-tabs.test-support'
import {
  bothTerminals,
  agentHooks,
  openTerminal,
  startTerminalsOnTheHost,
  type Rig
} from './teammate-terminals.test-support'
import { randomUUID } from 'node:crypto'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { spawnWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { teammateTabListKey } from './teammate-rules'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { TEAMMATE_HOMES_SESSION_PARTITION as TEAM } from '../../../shared/workspace-session/teammate-homes-session-partition'

afterEach(settleTeammateRig)

const SCOPE_LIST = teammateTabListKey(SCOPE)

const live = (r: Rig, ptyId: string) => r.runtime['ptysById'].get(ptyId)?.connected === true

const listed = async (r: Rig, deviceId: string) =>
  z
    .object({ terminals: z.array(z.looseObject({ ptyId: z.string().nullable() })) })
    .parse(await r.call(deviceId, 'terminal.list', { worktree: `id:${r.workspace}` }))
    .terminals.map((row) => row.ptyId)

it('stops or closes all of a Home’s terminals in the caller’s own list alone', async () => {
  const r = await rig()
  const { owners, mates } = await bothTerminals(r)
  const worktree = `id:${r.workspace}`
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home, { ownerPtyIds: [owners.ptyId] })
  try {
    const before = await probe.ownerState()
    // Sleeping the whole workspace stays the owner's.
    expect(await r.send('mate-desk', 'worktree.sleep', { worktree })).toMatchObject({ ok: false })
    await r.call('mate-desk', 'terminal.stop', { worktree })
    await chatTabCommandsSettled()
    expect(live(r, mates.ptyId)).toBe(false)
    expect(live(r, owners.ptyId)).toBe(true)
    expect(await probe.ownerState()).toBe(before)

    const again = await openTerminal(r, 'mate-desk')
    await chatTabCommandsSettled()
    expect(await r.call('mate-desk', 'terminal.closeAll', { worktree })).toMatchObject({
      closed: 1,
      stopped: 1
    })
    await chatTabCommandsSettled()
    expect(live(r, again.ptyId)).toBe(false)
    expect(live(r, owners.ptyId)).toBe(true)
    expect((await r.list('mate-desk')).tabs).toEqual([])
    expect(await probe.ownerState()).toBe(before)
  } finally {
    probe.close()
  }

  // The owner's closes the host's list alone, as before.
  const matesLast = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  await r.call('owner-desk', 'terminal.closeAll', { worktree })
  expect(live(r, owners.ptyId)).toBe(false)
  expect(live(r, matesLast.ptyId)).toBe(true)
})

it('sleeps a teammate’s own terminals alone, telling only their devices', async () => {
  const r = await rig()
  const { owners, mates } = await bothTerminals(r)
  const worktree = `id:${r.workspace}`
  // The daemon lists its live processes, and a sleep's stop waits for the exit.
  r.runtime['ptyController'] = {
    ...r.runtime['ptyController']!,
    listProcesses: async () =>
      [...r.runtime['ptysById'].values()]
        .filter((pty) => pty.connected)
        .map((pty) => ({ id: pty.ptyId, cwd: '', title: '' })),
    stopAndWait: async (ptyId) => {
      await r.runtime.onPtyExit(ptyId, 0)
      return true
    }
  }
  const sleepEvents = (deviceId: string) => {
    const replies = r.stream(deviceId, 'runtime.clientEvents.subscribe', {})
    return () =>
      replies.flatMap((reply) => {
        const event = z.object({ result: z.looseObject({ type: z.string() }) }).safeParse(reply)
          .data?.result
        return event?.type === 'worktreeTerminalSleepState' ? [event] : []
      })
  }
  // Mate's terminal runs a resumable agent, as K's saved tabs hold it; its record is captured as
  // the hook store tells it (the one read stood in for).
  const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
  const [matesTabId, matesLeafId] = mates.id.split('::')
  const matesPane = makePaneKey(matesTabId!, matesLeafId!)
  r.profile.setWorkspaceSession(
    {
      ...r.profile.getWorkspaceSession(TEAM),
      tabsByWorktree: {
        [K]: [
          {
            id: matesTabId!,
            ptyId: mates.ptyId,
            worktreeId: K,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      }
    },
    TEAM
  )
  const recorder = r.runtime['sleepResumeRecords']
  const capture = recorder.capture.bind(recorder)
  recorder.capture = async (worktreeId, ptyIds) => {
    const captured = await capture(worktreeId, ptyIds)
    captured.set(mates.ptyId, {
      retiredPaneKeys: [],
      records: [
        {
          paneKey: matesPane,
          tabId: matesTabId!,
          worktreeId,
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'claude-session-1' },
          prompt: '',
          state: 'done',
          capturedAt: 1,
          updatedAt: 1,
          origin: 'worktree-sleep',
          restoreOnTabOpenOnly: true,
          connectionId: null
        }
      ]
    })
    return captured
  }
  const owners$ = sleepEvents('owner-desk')
  const ownersPhone$ = sleepEvents('owner-phone')
  const mates$ = sleepEvents('mate-desk')
  const others$ = sleepEvents('other-desk')
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home, { ownerPtyIds: [owners.ptyId] })
  try {
    const before = await probe.ownerState()
    expect(await r.call('mate-desk', 'terminal.sleep', { worktree })).toMatchObject({
      stoppedPtyIds: [mates.ptyId]
    })
    await chatTabCommandsSettled()
    expect(live(r, mates.ptyId)).toBe(false)
    expect(live(r, owners.ptyId)).toBe(true)
    // Their devices hear it as the Home they address; no one else hears of it.
    await vi.waitFor(() =>
      expect(mates$()).toContainEqual(
        expect.objectContaining({ worktreeId: r.home, phase: 'committed', ptyIds: [mates.ptyId] })
      )
    )
    expect(mates$().every((event) => event.worktreeId === r.home)).toBe(true)
    expect([...owners$(), ...ownersPhone$(), ...others$()]).toEqual([])
    // A device that subscribes later is told the same way.
    const late = sleepEvents('owner-desk')
    const matesLate = sleepEvents('mate-phone')
    await vi.waitFor(() => expect(matesLate()).not.toEqual([]))
    expect(late()).toEqual([])
    // Its resume record is saved in K, in the teammates' partition, never the owner's session.
    expect(
      r.profile.getWorkspaceSession(TEAM).sleepingAgentSessionsByPaneKey?.[matesPane]
    ).toMatchObject({ worktreeId: K, agent: 'claude' })
    expect(probe.relays.filter((relay) => relay.via !== 'window')).toEqual([])
    expect(await probe.ownerState()).toBe(before)
  } finally {
    probe.close()
  }

  // A new terminal in the owner's list leaves Mate's list asleep; one in Mate's wakes it alone.
  const sleepKeys = () => [...r.runtime['terminalSleepStateByHostWorktree'].keys()]
  const home = spawnWorktreeTarget(r.workspace, null)
  ;(await r.runtime.acquireWorktreeTerminalSpawn(home))()
  expect(sleepKeys()).toEqual([`local|${K}`])
  ;(await r.runtime.acquireWorktreeTerminalSpawn(home, { list: SCOPE_LIST }))()
  expect(sleepKeys()).toEqual([])
  await vi.waitFor(() =>
    expect(mates$()).toContainEqual(expect.objectContaining({ phase: 'woken' }))
  )

  // Closing all of Mate's terminals drops their slept tab and record from the teammates' partition.
  await r.call('mate-desk', 'terminal.closeAll', { worktree })
  const team = r.profile.getWorkspaceSession(TEAM)
  expect(team.sleepingAgentSessionsByPaneKey?.[matesPane]).toBe(undefined)
  expect(team.tabsByWorktree[K] ?? []).toEqual([])
  expect((await r.list('mate-desk')).tabs).toEqual([])

  // The owner's sleep takes the host list's alone, as before; only their devices hear it, and an
  // owner's spawn wakes it while a teammate's does not.
  await r.call('owner-desk', 'terminal.sleep', { worktree })
  expect(live(r, owners.ptyId)).toBe(false)
  await vi.waitFor(() =>
    expect(owners$()).toContainEqual(
      expect.objectContaining({ worktreeId: r.workspace, ptyIds: [owners.ptyId] })
    )
  )
  expect(JSON.stringify(mates$())).not.toContain(owners.ptyId)
  expect(others$()).toEqual([])
  ;(await r.runtime.acquireWorktreeTerminalSpawn(home, { list: SCOPE_LIST }))()
  expect(sleepKeys()).toHaveLength(1)
  ;(await r.runtime.acquireWorktreeTerminalSpawn(home))()
  expect(sleepKeys()).toEqual([])
})

it('tells only a terminal’s own list’s devices of its bells and titles', async () => {
  const r = await rig()
  const { owners, mates } = await bothTerminals(r)
  const sideEffectBatches = (deviceId: string) => {
    const replies = r.stream(deviceId, 'runtime.clientEvents.subscribe', {})
    return () =>
      replies.flatMap((reply) => {
        const event = z
          .object({
            result: z.looseObject({
              type: z.string(),
              batch: z.looseObject({ ptyId: z.string(), worktreeId: z.string().optional() })
            })
          })
          .safeParse(reply).data?.result
        return event?.type === 'terminalSideEffects' ? [event.batch] : []
      })
  }
  const sideEffects = (deviceId: string) => {
    const batches = sideEffectBatches(deviceId)
    return () => batches().map((batch) => batch.ptyId)
  }
  const owners$ = sideEffects('owner-desk')
  const mates$ = sideEffectBatches('mate-desk')
  const others$ = sideEffects('other-desk')
  // The owner's window's own feed, and a main-side listener taking the default (host) lists.
  const windowFeed: string[] = []
  const hostListener: string[] = []
  Reflect.set(r.runtime, 'onTerminalSideEffects', (batch: { ptyId: string }) =>
    windowFeed.push(batch.ptyId)
  )
  r.runtime['terminalSideEffects'].setConsumerAvailable(true)
  const stopListening = r.runtime.onClientEvent(
    (event) => {
      if (event.type === 'terminalSideEffects') {
        hostListener.push(event.batch.ptyId)
      }
    },
    { consumesTerminalSideEffects: true }
  )
  await vi.waitFor(() =>
    expect(r.runtime['countTerminalSideEffectConsumingClientEventListeners']()).toBeGreaterThan(2)
  )
  for (const ptyId of [mates.ptyId, owners.ptyId]) {
    r.runtime.onPtyData(ptyId, '\x1b]0;Build\x1b\\\x07', 1_794_657_600_000)
  }
  await vi.waitFor(() => expect(owners$()).toContain(owners.ptyId))
  // Their own terminal's title reaches their own devices, naming the Home they address.
  await vi.waitFor(() =>
    expect(mates$()).toContainEqual(expect.objectContaining({ ptyId: mates.ptyId }))
  )
  expect(new Set(mates$().map((batch) => [batch.ptyId, batch.worktreeId].join(' ')))).toEqual(
    new Set([`${mates.ptyId} ${r.workspace}`])
  )
  // One emitted before its pane is recorded names no workspace; its minted id still places it.
  r.runtime['clientEvents'].emit({
    type: 'terminalSideEffects',
    batch: { ptyId: mates.ptyId, seq: 9001, facts: [{ kind: 'bell' }] }
  })
  await vi.waitFor(() =>
    expect(mates$()).toContainEqual(
      expect.objectContaining({ ptyId: mates.ptyId, seq: 9001, worktreeId: r.workspace })
    )
  )
  // A terminal no one can place (no record, an id minted in no workspace) is no one's news.
  r.runtime['clientEvents'].emit({
    type: 'terminalSideEffects',
    batch: { ptyId: 'stray-pty', seq: 1, facts: [{ kind: 'bell' }] }
  })
  stopListening()
  expect(owners$()).not.toContain(mates.ptyId)
  expect(others$()).not.toContain(mates.ptyId)
  expect([...new Set(windowFeed)]).toEqual([owners.ptyId])
  expect([...new Set(hostListener)]).toEqual([owners.ptyId])
})

it('lists each person’s own terminals alone in the Home', async () => {
  const r = await rig()
  const { owners, mates } = await bothTerminals(r)

  expect(await listed(r, 'mate-desk')).toEqual([mates.ptyId])
  expect(await listed(r, 'other-desk')).toEqual([])
  expect(await listed(r, 'owner-desk')).toEqual([owners.ptyId])
})

it('keeps a finished agent in a teammate’s terminal off the owner’s sidebar and notification feeds; his plugins see it in the Home', async () => {
  const r = await rig()
  const { owners, mates } = await bothTerminals(r)
  const hooks = await agentHooks(r)
  // The owner's sort stamps and pushes follow the host lists' feed; orchestration follows every pane.
  const ownersFeed: string[] = []
  const everyPane: string[] = []
  const pluginsFeed: string[] = []
  const badgeSource = {
    getAgentStatusSnapshotFn: () => hooks.server.getStatusSnapshot(),
    getAgentStatusRowsForPane: (paneKey: string) => hooks.server.getStatusSnapshotForPane(paneKey),
    agentTransitions: r.runtime.agentTransitions
  }
  const badgeWaitingPanes = new WaitingPanesTracker()
  const badgeChanged = vi.fn()
  const stops = [
    r.runtime.agentTransitions.subscribeHostLists((change) => ownersFeed.push(change.paneKey)),
    r.runtime.agentTransitions.subscribe((change) => everyPane.push(change.paneKey)),
    subscribeNeedsYouBadgeChanges(badgeSource, {
      isActive: () => true,
      onChange: badgeChanged,
      waitingPanes: badgeWaitingPanes
    }),
    // What the plugin host forwards of each accepted row.
    hooks.server.subscribeEnrichedStatus((row) => {
      const event = projectPluginAgentStatusChangedPayload(row, null)
      if (event) {
        pluginsFeed.push(`${event.paneKey} in ${event.workspaceId}`)
      }
    })
  ]
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home, { ownerPtyIds: [owners.ptyId] })
  // An agent in the terminal reports as a hook script does (its pane and workspace), works, then
  // finishes.
  const runAgent = (terminalTabId: string) => {
    const [tabId, leafId] = terminalTabId.split('::')
    const paneKey = makePaneKey(tabId!, leafId!)
    hooks.report({ paneKey, worktreeId: r.workspace, state: 'working' })
    hooks.report({ paneKey, worktreeId: r.workspace, state: 'done' })
    return paneKey
  }
  try {
    const before = await probe.ownerState()
    // A hook script's own post from their terminal (local hooks) is filed under their workspace
    // where it enters, as the terminal's reports are.
    const [matesTab, matesLeaf] = mates.id.split('::')
    const posted = await postHookEvent(
      hooks.server,
      buildBody(
        { hook_event_name: 'UserPromptSubmit', session_id: 'mate-session', prompt: 'task' },
        { paneKey: makePaneKey(matesTab!, matesLeaf!), tabId: matesTab!, worktreeId: r.workspace }
      )
    )
    expect(posted.status).toBe(204)
    expect(
      hooks.server
        .getStatusSnapshotForPane(makePaneKey(matesTab!, matesLeaf!))
        .map((row) => row.worktreeId)
    ).toEqual([r.runtime['ptysById'].get(mates.ptyId)!.worktreeId])
    // A teammate's waiting terminal raises neither owner alerts nor the owner's app-icon badge.
    const matesWaitingPane = makePaneKey(matesTab!, matesLeaf!)
    hooks.report({ paneKey: matesWaitingPane, worktreeId: r.workspace, state: 'waiting' })
    expect(badgeChanged).not.toHaveBeenCalled()
    expect((await countNeedsYouForBadge(badgeSource)).count).toBe(0)
    expect(
      (await countNeedsYouForBadge(badgeSource, Date.now, { waitingPanes: badgeWaitingPanes }))
        .count
    ).toBe(0)

    const matesPane = runAgent(mates.id)
    await chatTabCommandsSettled()
    expect(everyPane).toContain(matesPane)
    expect(ownersFeed).toEqual([])
    expect(badgeChanged).not.toHaveBeenCalled()
    // As a paired computer's agent would: named by the Home, never their own workspace's key.
    expect(pluginsFeed).toContain(`${matesPane} in ${r.workspace}`)
    expect(pluginsFeed.every((event) => event.endsWith(` in ${r.workspace}`))).toBe(true)
    pluginsFeed.length = 0
    expect(probe.relays.filter((relay) => relay.via !== 'window')).toEqual([])
    expect(await probe.ownerState()).toBe(before)

    // A pane no terminal here places (its terminal gone, say) may be a teammate's: no one's news.
    const strayPane = makePaneKey(randomUUID(), randomUUID())
    hooks.report({ paneKey: strayPane, worktreeId: r.workspace, state: 'working' })
    expect(everyPane).not.toContain(strayPane)
    expect(ownersFeed).toEqual([])
    const [ownersTab, ownersLeaf] = owners.id.split('::')
    hooks.report({
      paneKey: makePaneKey(ownersTab!, ownersLeaf!),
      worktreeId: r.workspace,
      state: 'waiting'
    })
    expect(badgeChanged).toHaveBeenCalled()
    expect((await countNeedsYouForBadge(badgeSource)).count).toBe(1)
    expect(
      (await countNeedsYouForBadge(badgeSource, Date.now, { waitingPanes: badgeWaitingPanes }))
        .count
    ).toBe(1)
    const ownersPane = runAgent(owners.id)
    expect(ownersFeed).toContain(ownersPane)
    expect(pluginsFeed).toEqual([
      `${ownersPane} in ${r.workspace}`,
      `${ownersPane} in ${r.workspace}`,
      `${ownersPane} in ${r.workspace}`
    ])
  } finally {
    probe.close()
    for (const stop of stops) {
      stop()
    }
    hooks.detach()
  }
})

it('sleeps a teammate’s own chats alone in their Home, and every chat there for the owner', async () => {
  const r = await rig()
  const slept = async (deviceId: string) => {
    const result = z
      .object({
        stoppedSessionIds: z.array(z.string()),
        failures: z.array(z.looseObject({ sessionId: z.string().optional() })).optional()
      })
      .parse(
        await r.call(deviceId, 'agentSession.sleepWorkspace', {
          workspaceId: r.home
        })
      )
    return [
      ...result.stoppedSessionIds,
      ...(result.failures ?? []).flatMap((f) => f.sessionId ?? [])
    ]
  }

  const mates = await slept('mate-desk')
  expect(mates).not.toContain(O)
  expect(mates.length).toBeGreaterThan(0)
  expect(mates.every((sessionId) => [B, C].includes(sessionId))).toBe(true)
  expect(await slept('owner-desk')).toContain(O)
})

it('sizes a teammate’s terminal as a paired server does, and never holds the owner’s resizes for it', async () => {
  const r = await rig()
  const { owners, mates } = await bothTerminals(r)
  r.runtime['ptyController']!.resize = () => true
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home, { ownerPtyIds: [owners.ptyId] })
  try {
    // A phone on their terminal keeps its size: no host pane takes it back.
    expect(r.runtime.getMobileDisplayMode(mates.ptyId)).toBe('desktop')
    expect(r.runtime.getMobileDisplayMode(owners.ptyId)).toBe('auto')
    // A phone fits the terminal, then a desktop takes it back.
    const fitThenReclaim = async (ptyId: string) => {
      const releaseFreshLayout = r.runtime['terminalSizes'].records.freshLayouts.acquire(ptyId)
      try {
        const targets: PtyLayoutTarget[] = [
          { kind: 'phone', cols: 40, rows: 20, ownerClientId: 'mate-phone' },
          { kind: 'desktop', cols: 120, rows: 40 }
        ]
        for (const target of targets) {
          expect(await r.runtime['terminalSizes'].layouts.enqueue(ptyId, target)).toMatchObject({
            ok: true
          })
        }
      } finally {
        releaseFreshLayout()
      }
    }
    const before = await probe.ownerState()
    const relays = probe.relays.length
    await fitThenReclaim(mates.ptyId)
    expect(r.runtime.isResizeSuppressed()).toBe(false)
    // The window hears nothing of a fit of a terminal it does not show.
    expect(probe.relays.slice(relays)).toEqual([])
    expect(await probe.ownerState()).toBe(before)

    // The owner's own reclaim still holds the window's collateral resizes.
    await fitThenReclaim(owners.ptyId)
    expect(r.runtime.isResizeSuppressed()).toBe(true)

    // A paired desktop sizes the terminal, then leaves it: only the owner's goes back to the host's size.
    const viewThenLeave = async (ptyId: string) => {
      const releaseFreshLayout = r.runtime['terminalSizes'].records.freshLayouts.acquire(ptyId)
      try {
        await r.runtime.updateRemoteDesktopViewer(ptyId, `sub-${ptyId}`, 'desk', 100, 30)
        await r.runtime.unregisterRemoteDesktopViewer(ptyId, `sub-${ptyId}`)
        return r.runtime['terminalSizes'].records.layouts.get(ptyId)?.kind
      } finally {
        releaseFreshLayout()
      }
    }
    expect(await viewThenLeave(mates.ptyId)).toBe('remote-desktop')
    expect(await viewThenLeave(owners.ptyId)).toBe('desktop')
  } finally {
    probe.close()
  }
})

it('never tells the owner’s window of a teammate’s terminal’s phone, take-back or saved sizes', async () => {
  const r = await rig()
  const { owners, mates } = await bothTerminals(r)
  r.runtime['ptyController']!.resize = () => true
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home, { ownerPtyIds: [owners.ptyId] })
  // A phone fits the terminal and types in it, then a desktop takes it back.
  const phoneThenTakeBack = async (ptyId: string) => {
    const relays = probe.relays.length
    const releaseFreshLayout = r.runtime['terminalSizes'].records.freshLayouts.acquire(ptyId)
    try {
      const phone: PtyLayoutTarget = { kind: 'phone', cols: 40, rows: 20, ownerClientId: 'phone' }
      expect(await r.runtime['terminalSizes'].layouts.enqueue(ptyId, phone)).toMatchObject({
        ok: true
      })
      r.runtime.markMobileActor(ptyId, 'phone')
      const hydration = {
        sizes: [...r.runtime.getAllTerminalFitOverrides().keys()],
        drivers: [...r.runtime.getAllTerminalDrivers().keys()]
      }
      // Its resize fails, so the take-back clears the held fit itself.
      r.runtime['ptyController']!.resize = () => false
      await r.runtime.reclaimTerminalForDesktop(ptyId)
      r.runtime['ptyController']!.resize = () => true
      return { relays: probe.relays.slice(relays).map((relay) => relay.name), hydration }
    } finally {
      releaseFreshLayout()
    }
  }
  try {
    const before = await probe.ownerState()
    const matesRun = await phoneThenTakeBack(mates.ptyId)
    expect(matesRun.relays).toEqual([])
    expect(matesRun.hydration).toEqual({ sizes: [], drivers: [] })
    expect(await probe.ownerState()).toBe(before)

    const ownersRun = await phoneThenTakeBack(owners.ptyId)
    expect(ownersRun.relays).toEqual(
      expect.arrayContaining(['terminalFitOverrideChanged', 'terminalDriverChanged'])
    )
    expect(ownersRun.hydration).toEqual({ sizes: [owners.ptyId], drivers: [owners.ptyId] })
  } finally {
    probe.close()
  }
})

it('stamps a headless host’s Recent for the owner’s new terminal, never for a teammate’s', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  // A headless host (serve, orcad) stamps Recent itself: no window does.
  r.runtime['authoritativeWindowId'] = HEADLESS_RUNTIME_WINDOW_ID
  const recent = () => r.profile.getFolderWorkspace(r.home.slice('folder:'.length))?.lastActivityAt
  const before = recent()

  await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  expect(recent()).toBe(before)

  await openTerminal(r, 'owner-desk')
  await chatTabCommandsSettled()
  expect(recent()).not.toBe(before)
})
