// With no desktop window, the owner's read/unread/clear marks drive worktree.ps and session tabs
// through the real dispatcher, runtime, status lookup and profile store without leaking to teammates.
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { O, rig, settleTeammateRig } from '../../../../bots/team-share/teammate-tabs.test-support'

afterEach(async () => {
  vi.useRealTimers()
  await settleTeammateRig()
})

const psSchema = z.object({
  worktrees: z.array(
    z.looseObject({
      agents: z.array(z.looseObject({ paneKey: z.string(), activity: z.unknown().optional() }))
    })
  )
})
const wireStatusRows = (runtime: object, read: () => readonly Record<string, unknown>[]) => {
  Object.defineProperty(runtime, 'getAgentStatusSnapshotFn', { value: read, configurable: true })
  Object.defineProperty(runtime, 'getAgentStatusSnapshotForPaneFn', {
    value: (k: string) => read().filter((row) => row.paneKey === k),
    configurable: true
  })
}

it('holds the turn in view on unread, preserves newer reads and manual marks, and skips panes past upToTimestamp', async () => {
  const r = await rig()
  vi.useFakeTimers({ shouldAdvanceTime: false, toFake: ['Date'] })
  vi.setSystemTime(2000)
  await r.call('owner-phone', 'agentActivity.mark', {
    patch: {
      acknowledgedAgentsByPaneKey: {
        'p:1': 2000,
        's:1': 1000,
        'e:1': 2000,
        'l:1': 1000,
        'm:1': 2000
      },
      manuallyUnreadTurnsByPaneKey: { 'k:1': 2500 }
    }
  })
  let rows: Record<string, unknown>[] = [
    { paneKey: 'p:1', state: 'working', stateStartedAt: 1500, receivedAt: 1500 },
    { paneKey: 'm:1', state: 'done', stateStartedAt: 2200, receivedAt: 2200 },
    { paneKey: 'k:1', state: 'working', stateStartedAt: 1500, receivedAt: 1500 }
  ]
  wireStatusRows(r.runtime, () => rows)
  vi.spyOn(r.runtime, 'applyAgentPaneActivity').mockImplementation(async () => {
    await r.call('owner-desk', 'agentActivity.mark', {
      patch: { acknowledgedAgentsByPaneKey: { 's:1': 2000, 'e:1': 2000 } }
    })
    vi.setSystemTime(2005)
    rows = [{ paneKey: 'p:1', state: 'working', stateStartedAt: 2500, receivedAt: 2500 }]
    await r.call('owner-desk', 'agentActivity.mark', {
      patch: { acknowledgedAgentsByPaneKey: { 'l:1': 2005 } }
    })
    throw new Error('agent_activity_needs_desktop_window')
  })
  await r.call('owner-phone', 'agentActivity.setRead', {
    paneKeys: ['p:1', 's:1', 'e:1', 'l:1', 'm:1', 'k:1'],
    read: false,
    upToTimestamp: 1500
  })
  const ui = r.profile.getUI()
  expect(ui.acknowledgedAgentsByPaneKey).toEqual({
    's:1': 2000,
    'e:1': 2000,
    'l:1': 2005,
    'm:1': 2000
  })
  expect(ui.manuallyUnreadTurnsByPaneKey).toEqual({ 'p:1': 1500, 'k:1': 2500 })
})

it('drives headless worktree.ps and session-tab unread across turns, marks, and window handoff', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  const paneKey = chatPaneKey(O)
  let turn: { state: 'working' | 'done'; at: number } = { state: 'working', at: 900 }
  wireStatusRows(r.runtime, () => [
    {
      paneKey,
      tabId: `agent-session:${O}`,
      worktreeId: r.workspace,
      connectionId: null,
      state: turn.state,
      agentType: 'claude',
      prompt: 'Fix the build',
      stateStartedAt: turn.at,
      receivedAt: turn.at,
      structuredHost: 'owned'
    }
  ])
  const ps = async (dev: string) =>
    psSchema
      .parse(await r.call(dev, 'worktree.ps', {}))
      .worktrees.flatMap((w) => w.agents)
      .find((a) => a.paneKey === paneKey)?.activity
  const tabs = await r.subscribe('owner-phone', false, undefined, 'mobile')
  const unread = () => tabs.at(-1)!.tabs.flatMap((t) => (t.unread ? [t.sessionId] : []))
  const listUnread = async (dev: string) =>
    (await r.list(dev, undefined, undefined, 'mobile')).tabs.flatMap((t) =>
      t.unread ? [t.sessionId] : []
    )
  const setRead = (read: boolean) =>
    r.call('owner-phone', 'agentActivity.setRead', {
      paneKeys: [paneKey],
      read,
      upToTimestamp: 1000
    })
  expect(await ps('owner-phone')).toMatchObject({ listed: true, unread: false, clearable: false })
  expect(unread()).toEqual([])
  turn = { state: 'done', at: 1000 }
  expect(await ps('owner-phone')).toMatchObject({
    listed: true,
    unread: true,
    clearable: true,
    title: 'Fix the build'
  })
  expect([
    await ps('mate-phone'),
    await listUnread('owner-phone'),
    await listUnread('mate-phone')
  ]).toEqual([undefined, [O], []])
  await setRead(true)
  expect(await ps('owner-phone')).toMatchObject({ listed: true, unread: false })
  await vi.waitFor(() => expect(unread()).toEqual([]))
  await setRead(false)
  expect(await ps('owner-phone')).toMatchObject({ listed: true, unread: true })
  await vi.waitFor(() => expect(unread()).toEqual([O]))
  const verdict = {
    listed: true as const,
    status: 'done' as const,
    unread: false,
    clearable: true,
    sortAt: 1000,
    title: 'O'
  }
  r.runtime.setAgentListPublication({ publishedAt: 1500, verdicts: { [paneKey]: verdict } })
  expect([await ps('owner-phone'), await ps('mate-phone')]).toEqual([verdict, verdict])
  await vi.waitFor(() => expect(unread()).toEqual([]))
  r.runtime.withholdAgentList()
  expect(await ps('owner-phone')).toBeUndefined()
  r.runtime.setAgentListPublication(null)
  expect(await ps('owner-phone')).toMatchObject({ listed: true, unread: true })
  expect(await ps('mate-phone')).toBeUndefined()
  await vi.waitFor(() => expect(unread()).toEqual([O]))
  await r.call('owner-phone', 'agentActivity.clear', { paneKeys: [paneKey], upToTimestamp: 1000 })
  expect(await ps('owner-phone')).toEqual({ listed: false })
  await vi.waitFor(() => expect(unread()).toEqual([]))
})
