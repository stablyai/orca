// With no desktop window, the owner's read/unread/clear marks drive worktree.ps and session tabs
// through the real dispatcher, runtime, status lookup and profile store without leaking to teammates.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { BotChatTreeReadSchema } from '../../../../../shared/bots/chat-tree/bot-chat-tree-schema'
import { makeTestBot } from '../../../../bots/bot.test-fixture'
import { root } from '../../../agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import {
  O,
  TEAMMATE,
  rig,
  settleTeammateRig
} from '../../../../bots/team-share/teammate-tabs.test-support'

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

it('scopes agentListChanged botIds to the changed bot without leaking private bots to teammates', async () => {
  const r = await rig()
  const privateDir = join(root, 'private-bot')
  const plainDir = join(root, 'plain-workspace')
  mkdirSync(privateDir, { recursive: true })
  mkdirSync(plainDir, { recursive: true })
  const privateFolder = r.profile.createFolderWorkspace({
    projectGroupId: r.groupId,
    folderPath: privateDir,
    name: 'Private bot home',
    connectionId: null
  }).id
  const plainFolder = r.profile.createFolderWorkspace({
    projectGroupId: r.groupId,
    folderPath: plainDir,
    name: 'Non-bot workspace',
    connectionId: null
  }).id
  r.profile.saveBot(makeTestBot({ id: 'bot-private', folderWorkspaceId: privateFolder }))
  const privateSessionId = await r.create('owner-desk', `id:folder:${privateFolder}`)
  const plainSessionId = await r.create('owner-desk', `id:folder:${plainFolder}`)
  expect(r.host.deps.store.getConversation(privateSessionId)?.location.workspaceId).toBe(
    `folder:${privateFolder}`
  )
  expect(r.host.deps.store.getConversation(plainSessionId)?.location.workspaceId).toBe(
    `folder:${plainFolder}`
  )

  const bot1Pane = chatPaneKey(O)
  const bot2Pane = chatPaneKey(privateSessionId)
  const plainChatPane = chatPaneKey(plainSessionId)
  const unrelatedTermPane = 'term-unrelated:leaf-1'
  wireStatusRows(r.runtime, () => [
    {
      paneKey: bot1Pane,
      tabId: `agent-session:${O}`,
      worktreeId: r.home,
      connectionId: null,
      state: 'done',
      agentType: 'claude',
      prompt: 'Bot 1 turn',
      stateStartedAt: 1000,
      receivedAt: 1000,
      structuredHost: 'owned'
    }
  ])

  const ownerReplies = r.stream('owner-phone', 'runtime.clientEvents.subscribe', null)
  const mateReplies = r.stream('mate-phone', 'runtime.clientEvents.subscribe', null)
  const agentListChangedSchema = z.object({
    type: z.literal('agentListChanged'),
    botIds: z.array(z.string()).optional()
  })
  const agentListEvents = (replies: unknown[]) =>
    replies.flatMap((reply) => {
      if (
        reply &&
        typeof reply === 'object' &&
        'ok' in reply &&
        reply.ok === true &&
        'result' in reply
      ) {
        const parsed = agentListChangedSchema.safeParse(reply.result)
        return parsed.success ? [parsed.data] : []
      }
      return []
    })
  const hasReady = (replies: unknown[]) =>
    replies.some(
      (reply) =>
        reply &&
        typeof reply === 'object' &&
        'ok' in reply &&
        reply.ok === true &&
        'result' in reply &&
        reply.result &&
        typeof reply.result === 'object' &&
        'type' in reply.result &&
        reply.result.type === 'ready'
    )
  await vi.waitFor(() => {
    expect(hasReady(ownerReplies)).toBe(true)
    expect(hasReady(mateReplies)).toBe(true)
  })

  const bot1Unread = async () =>
    BotChatTreeReadSchema.parse(
      await r.call('owner-phone', 'bots.chatTree', { botId: TEAMMATE.botId }, 'mobile')
    ).chats.find((chat) => chat.chatId === O)?.unread

  // Headless unread starts true for finished turn on bot-1.
  expect(await bot1Unread()).toBe(true)

  // 1) Unrelated terminal pane and non-bot workspace chat mark changes -> botIds: [] (0 bots re-read).
  await r.call('owner-phone', 'agentActivity.setRead', {
    paneKeys: [unrelatedTermPane, plainChatPane],
    read: true,
    upToTimestamp: 1000
  })
  await vi.waitFor(() => expect(agentListEvents(ownerReplies)).toHaveLength(1))
  expect(agentListEvents(ownerReplies).at(-1)).toEqual({ type: 'agentListChanged', botIds: [] })

  // 2) Headless read mark on bot-1 -> botIds: ['bot-1'], and bots.chatTree unread becomes false.
  await r.call('owner-phone', 'agentActivity.setRead', {
    paneKeys: [bot1Pane],
    read: true,
    upToTimestamp: 1000
  })
  await vi.waitFor(() => expect(agentListEvents(ownerReplies)).toHaveLength(2))
  expect(agentListEvents(ownerReplies).at(-1)).toEqual({
    type: 'agentListChanged',
    botIds: [TEAMMATE.botId]
  })
  expect(await bot1Unread()).toBe(false)

  // 3) Headless read mark on private bot-2 -> owner gets ['bot-private'], teammate gets [] (no leak).
  await vi.waitFor(() => expect(agentListEvents(mateReplies)).toHaveLength(2))
  await r.call('owner-phone', 'agentActivity.setRead', {
    paneKeys: [bot2Pane],
    read: true,
    upToTimestamp: 1000
  })
  await vi.waitFor(() => expect(agentListEvents(ownerReplies)).toHaveLength(3))
  expect(agentListEvents(ownerReplies).at(-1)).toEqual({
    type: 'agentListChanged',
    botIds: ['bot-private']
  })
  await vi.waitFor(() => expect(agentListEvents(mateReplies)).toHaveLength(3))
  expect(agentListEvents(mateReplies).at(-1)).toEqual({ type: 'agentListChanged', botIds: [] })

  // 4) Desktop publication handoff: null -> pub1 is unscoped; pub1 -> pub2 diffing only an unrelated
  //    pane scopes to []; pub2 -> pub3 diffing bot-1 scopes to ['bot-1']; pub3 -> null is unscoped.
  const baseVerdict = {
    listed: true as const,
    status: 'done' as const,
    unread: false,
    clearable: true,
    sortAt: 1000,
    title: 'Agent'
  }
  r.runtime.setAgentListPublication({
    publishedAt: 1500,
    verdicts: { [bot1Pane]: baseVerdict, [unrelatedTermPane]: baseVerdict }
  })
  await vi.waitFor(() => expect(agentListEvents(ownerReplies)).toHaveLength(4))
  expect(agentListEvents(ownerReplies).at(-1)).toEqual({ type: 'agentListChanged' })

  r.runtime.setAgentListPublication({
    publishedAt: 1600,
    verdicts: {
      [bot1Pane]: baseVerdict,
      [unrelatedTermPane]: { ...baseVerdict, unread: true }
    }
  })
  await vi.waitFor(() => expect(agentListEvents(ownerReplies)).toHaveLength(5))
  expect(agentListEvents(ownerReplies).at(-1)).toEqual({ type: 'agentListChanged', botIds: [] })

  r.runtime.setAgentListPublication({
    publishedAt: 1700,
    verdicts: {
      [bot1Pane]: { ...baseVerdict, unread: true },
      [unrelatedTermPane]: { ...baseVerdict, unread: true }
    }
  })
  await vi.waitFor(() => expect(agentListEvents(ownerReplies)).toHaveLength(6))
  expect(agentListEvents(ownerReplies).at(-1)).toEqual({
    type: 'agentListChanged',
    botIds: [TEAMMATE.botId]
  })
  expect(await bot1Unread()).toBe(true)

  r.runtime.setAgentListPublication(null)
  await vi.waitFor(() => expect(agentListEvents(ownerReplies)).toHaveLength(7))
  expect(agentListEvents(ownerReplies).at(-1)).toEqual({ type: 'agentListChanged' })
})
