import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { useAppStore } from '@/store'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import {
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionVersionByWorktree
} from '@/runtime/local-structured-session-tabs-sync/inventory-generation-fence'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  ENV,
  WT,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { captureWebSessionIntentOwner } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import {
  isWebSessionCloseIntentPending,
  recordWebSessionCloseIntent
} from '@/runtime/web-session-tabs-sync/closing/web-session-close-intent'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '@/runtime/native-chat/local-sessions/local-structured-session-owner'
import {
  CHAT,
  PAIRED,
  GROUP_MEMBER,
  room,
  selectWorkspace,
  located,
  listedChat,
  deferredFixtureReveal
} from './structured-session-open-races.test-fixture'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import type * as RuntimeCapabilityProof from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type * as WorktreeActivation from '@/lib/workspace/activation/worktree-activation'
import {
  activateAiVaultStructuredSession,
  openDesktopStructuredSession
} from './activate-ai-vault-structured-session'
import { revealStructuredSession } from './structured-session-restore'
import { resumeAiVaultSessionHere } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-here'
import { readBotGroupsForOpen, refreshBotHostGroups } from '../../bot-group-list'
import { openBotGroup, startBotGroupThread } from '../../bot-group-catalog'
import { publishBotGroups } from '../../bot-group-catalog-snapshot'

const rpc = vi.hoisted(() => vi.fn<(method: string) => Promise<unknown>>())
const capabilityProbe = vi.hoisted(() => vi.fn(async () => true))
const activateFolder = vi.hoisted(() =>
  vi.fn<
    (
      id: string
    ) =>
      | { opened: { primaryTabId: string | null } }
      | { refused: { reason: string; failureNotified: boolean } }
  >()
)
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const { ANSWERING_TRANSPORT, runtimeRpcClientWithLayoutApply } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const withLayoutApply = runtimeRpcClientWithLayoutApply(
    await importOriginal<typeof RuntimeRpcCallModule>()
  )
  const mocked = {
    ...withLayoutApply,
    callRuntimeRpc: (
      target: Parameters<typeof withLayoutApply.callRuntimeRpc>[0],
      method: string,
      params?: unknown
    ) =>
      target.kind === 'local' && method === 'layout.apply'
        ? withLayoutApply.callRuntimeRpc(target, method, params)
        : rpc(method),
    callRuntimeRpcResponse: async (_host: unknown, method: string) => ({
      ok: true,
      result: await rpc(method)
    })
  }
  const transport = Object.getOwnPropertyDescriptor(withLayoutApply, ANSWERING_TRANSPORT)
  if (transport) {
    Object.defineProperty(mocked, ANSWERING_TRANSPORT, transport)
  }
  return mocked
})
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', async (load) => ({
  ...(await load<typeof RuntimeCapabilityProof>()),
  runtimeEnvironmentSupportsCapability: capabilityProbe
}))
vi.mock('@/lib/workspace/activation/worktree-activation', async (load) => ({
  ...(await load<typeof WorktreeActivation>()),
  activateAndRevealWorktree: (worktreeId: string) => selectWorkspace(worktreeId),
  activateAndRevealFolderWorkspaceWithOutcome: (id: string) => activateFolder(id)
}))

let main: TabsDrawnFromMain | undefined

beforeEach(async () => {
  resetWebSessionTabsSyncTestState()
  localStructuredSessionVersionByWorktree.clear()
  localStructuredSessionEpochHistoryByWorktree.clear()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ fetchFolderWorkspaces: async () => {} })
  selectWorkspace(WT)
  rpc.mockReset()
  capabilityProbe.mockReset().mockResolvedValue(true)
  activateFolder.mockReset().mockImplementation((id: string) => {
    selectWorkspace(`folder:${id}`)
    return { opened: { primaryTabId: null } }
  })
  main = await drawTabsFromMain(useAppStore)
})

afterEach(() => {
  vi.useRealTimers()
  main?.close()
  main = undefined
})

it('opens a revealed paired chat from the list before any subscription frame arrives', async () => {
  let revealed = false
  rpc.mockImplementation(async (method) => {
    if (method === 'orchestration.partyLocation') {
      return located(CHAT)
    }
    if (method === 'agentSession.reveal') {
      revealed = true
      return { ok: true, sessionId: CHAT, workspaceId: WT, agent: 'codex' }
    }
    return revealed ? listedChat(CHAT) : makeSnapshot([])
  })

  const result = await openDesktopStructuredSession(
    { kind: 'notification', sessionId: CHAT, worktreeId: WT },
    { target: PAIRED }
  )

  expect(result).toMatchObject({ kind: 'opened', target: { sessionId: CHAT } })
  expect(useAppStore.getState().getActiveTab(WT)?.entityId).toBe(CHAT)
})

it('keeps the newer workspace selection after a pending paired reveal completes', async () => {
  const reveal = deferredFixtureReveal()
  rpc.mockImplementation(reveal.respond)

  const opening = activateAiVaultStructuredSession(
    { structuredSession: { sessionId: CHAT, workspaceId: WT } },
    undefined,
    PAIRED
  )
  await reveal.started
  selectWorkspace('repo::/new-selection')
  // Represent a subscription that did catch up, so the old open would normally show its workspace.
  useAppStore.getState().createUnifiedTab(WT, 'agent-session', {
    entityId: CHAT,
    label: 'Restored chat',
    executionHostId: 'runtime:web-env-1',
    activate: false
  })
  reveal.resolve({ ok: true, sessionId: CHAT, workspaceId: WT, agent: 'codex' })
  const accepted = await opening
  expect(useAppStore.getState().activeWorktreeId).toBe('repo::/new-selection')
  expect(accepted).toBe(false)
})

it('does not navigate after a browse opening has been replaced during reveal', async () => {
  const reveal = deferredFixtureReveal()
  rpc.mockImplementation(reveal.respond)
  const original = 'repo::/original-workspace'
  const first = { mode: 'browse', initialQuery: 'first' }
  selectWorkspace(original)
  useAppStore.setState({ activeModal: 'agent-session-history', modalData: first })
  const opening = openDesktopStructuredSession(
    { kind: 'history', structuredSession: { sessionId: CHAT, workspaceId: WT } },
    { target: PAIRED, current: () => useAppStore.getState().modalData === first }
  )
  await reveal.started
  const second = { mode: 'browse', initialQuery: 'second' }
  useAppStore.setState({ modalData: second })
  useAppStore.getState().createUnifiedTab(WT, 'agent-session', {
    entityId: CHAT,
    label: 'Restored chat',
    executionHostId: 'runtime:web-env-1',
    activate: false
  })
  reveal.resolve({ ok: true, sessionId: CHAT, workspaceId: WT, agent: 'codex' })
  expect(await opening).toEqual({ kind: 'superseded' })
  expect(useAppStore.getState().activeWorktreeId).toBe(original)
  expect(useAppStore.getState().modalData).toBe(second)
})

it('reports a completed browse activation when its own tab change dismisses history', async () => {
  rpc.mockResolvedValue(makeSnapshot([]))
  const start = { mode: 'browse', initialQuery: 'first' }
  useAppStore.setState({ activeModal: 'agent-session-history', modalData: start })
  useAppStore.getState().createUnifiedTab(WT, 'agent-session', {
    entityId: CHAT,
    label: 'Restored chat',
    executionHostId: 'runtime:web-env-1',
    activate: false
  })
  const stop = useAppStore.subscribe(() => {
    if (
      useAppStore.getState().getActiveTab(WT)?.entityId === CHAT &&
      useAppStore.getState().activeModal === 'agent-session-history'
    ) {
      useAppStore.setState({ activeModal: 'none', modalData: {} })
    }
  })
  try {
    const result = await openDesktopStructuredSession(
      { kind: 'history', structuredSession: { sessionId: CHAT, workspaceId: WT } },
      { target: PAIRED, current: () => useAppStore.getState().modalData === start }
    )
    expect(useAppStore.getState().getActiveTab(WT)?.entityId).toBe(CHAT)
    expect(useAppStore.getState().activeModal).toBe('none')
    expect(result).toMatchObject({ kind: 'opened', target: { sessionId: CHAT } })
  } finally {
    stop()
  }
})

it('keeps a separate wanted open when the initiating browse dialog is dismissed', async () => {
  const reveal = deferredFixtureReveal()
  rpc.mockImplementation(reveal.respond)
  const first = { mode: 'browse', initialQuery: 'first' }
  useAppStore.setState({ activeModal: 'agent-session-history', modalData: first })
  const source = {
    kind: 'history',
    structuredSession: { sessionId: CHAT, workspaceId: WT }
  } as const
  const browse = openDesktopStructuredSession(source, {
    target: PAIRED,
    current: () => useAppStore.getState().modalData === first
  })
  await reveal.started
  const independent = openDesktopStructuredSession(source, { target: PAIRED })
  useAppStore.setState({ activeModal: 'none', modalData: {} })
  useAppStore.getState().createUnifiedTab(WT, 'agent-session', {
    entityId: CHAT,
    label: 'Restored chat',
    executionHostId: 'runtime:web-env-1',
    activate: false
  })
  reveal.resolve({ ok: true, sessionId: CHAT, workspaceId: WT, agent: 'codex' })
  expect(await independent).toMatchObject({ kind: 'opened', target: { sessionId: CHAT } })
  expect(useAppStore.getState().getActiveTab(WT)?.entityId).toBe(CHAT)
  expect(await browse).toEqual({ kind: 'superseded' })
  expect(reveal.calls()).toBe(1)
})

it('does not report a shared open to a scoped participant that no longer wants it', async () => {
  const reveal = deferredFixtureReveal()
  rpc.mockImplementation(reveal.respond)
  const source = {
    kind: 'history',
    structuredSession: { sessionId: CHAT, workspaceId: WT }
  } as const
  let joiningCurrent = true
  const opening = openDesktopStructuredSession(source, { target: PAIRED, current: () => true })
  await reveal.started
  const joining = openDesktopStructuredSession(source, {
    target: PAIRED,
    current: () => joiningCurrent
  })
  joiningCurrent = false
  useAppStore.getState().createUnifiedTab(WT, 'agent-session', {
    entityId: CHAT,
    label: 'Restored chat',
    executionHostId: 'runtime:web-env-1',
    activate: false
  })
  reveal.resolve({ ok: true, sessionId: CHAT, workspaceId: WT, agent: 'codex' })
  expect(await opening).toMatchObject({ kind: 'opened', target: { sessionId: CHAT } })
  expect(await joining).toEqual({ kind: 'superseded' })
  expect(useAppStore.getState().getActiveTab(WT)?.entityId).toBe(CHAT)
})

it('keeps the latest chat open when the older reveal finishes first', async () => {
  const secondChat = 'second-chat'
  const secondWorkspace = 'repo::/second-workspace'
  const targets = [
    { sessionId: CHAT, worktreeId: WT },
    { sessionId: secondChat, worktreeId: secondWorkspace }
  ]
  const calls = targets.map(() => ({
    started: Promise.withResolvers<void>(),
    reveal: Promise.withResolvers<unknown>()
  }))
  let locateIndex = 0
  let revealIndex = 0
  rpc.mockImplementation(async (method) => {
    if (method === 'orchestration.partyLocation') {
      const { sessionId, worktreeId } = targets[locateIndex++]
      return located(sessionId, worktreeId)
    }
    if (method === 'agentSession.reveal') {
      const call = calls[revealIndex++]
      call.started.resolve()
      return call.reveal.promise
    }
    return makeSnapshot([])
  })
  selectWorkspace('repo::/original-workspace')
  const open = ({ sessionId, worktreeId }: (typeof targets)[number]) =>
    openDesktopStructuredSession(
      { kind: 'history', structuredSession: { sessionId, workspaceId: worktreeId } },
      { target: PAIRED }
    )
  const first = open(targets[0])
  await calls[0].started.promise
  const second = open(targets[1])
  await calls[1].started.promise
  const duplicate = open(targets[1])
  for (const [index, { sessionId, worktreeId }] of targets.entries()) {
    useAppStore.getState().createUnifiedTab(worktreeId, 'agent-session', {
      entityId: sessionId,
      label: 'Restored chat',
      executionHostId: 'runtime:web-env-1',
      activate: false
    })
    calls[index].reveal.resolve({ ok: true, sessionId, workspaceId: worktreeId, agent: 'codex' })
    await (index === 0 ? first : second)
  }
  expect(await duplicate).toEqual(await second)
  expect(revealIndex).toBe(2)
  expect(useAppStore.getState().activeWorktreeId).toBe(secondWorkspace)
})

it('joins a cold host group-list read and opens the room for a member clicked during that read', async () => {
  const groups = Promise.withResolvers<{ groups: BotGroup[] }>()
  rpc.mockImplementation(async (method) => {
    if (method === 'bots.groups.list') {
      return groups.promise
    }
    return method === 'orchestration.partyLocation' ? located(GROUP_MEMBER) : { ok: false }
  })
  const list = refreshBotHostGroups('local')
  const session = { structuredSession: { sessionId: GROUP_MEMBER, workspaceId: WT } }
  const first = activateAiVaultStructuredSession(session, undefined, { kind: 'local' })
  const second = activateAiVaultStructuredSession(session, undefined, { kind: 'local' })
  await Promise.resolve()
  groups.resolve({ groups: [room] })
  await Promise.all([list, first, second])
  await main!.settle()

  const state = useAppStore.getState()
  expect(state.activeWorktreeId).toBe('folder:research-home')
  expect(state.getActiveTab('folder:research-home')?.entityId).toBe('research-room')
  expect(rpc.mock.calls).toEqual([['bots.groups.list']])
})

it('uses the history row’s paired host and opens its room when a newer group read wins', async () => {
  const older = Promise.withResolvers<{ groups: BotGroup[] }>()
  const host = 'runtime:web-env-1'
  const pairedRoom = { ...room, id: 'paired-room', folderWorkspaceId: 'paired-room-home' }
  useAppStore.setState({
    folderWorkspaces: [makeFolderWorkspace({ id: 'paired-room-home', executionHostId: host })]
  })
  rpc.mockImplementationOnce(() => older.promise)
  rpc.mockResolvedValue({ groups: [pairedRoom] })
  const initialRead = refreshBotHostGroups(host)
  const session = {
    structuredSession: { sessionId: GROUP_MEMBER, workspaceId: WT },
    executionHostId: host
  } as const
  const opening = activateAiVaultStructuredSession(session)
  try {
    await refreshBotHostGroups(host)
    await new Promise<void>((resolve) => setImmediate(resolve))
    await main!.settle()
    expect(useAppStore.getState().getActiveTab('folder:paired-room-home')).toMatchObject({
      entityId: 'paired-room',
      executionHostId: host
    })
  } finally {
    older.resolve({ groups: [] })
    await Promise.all([initialRead, opening])
  }
})

it.each(['rejects', 'times out'])(
  'returns unavailable when a pending group read %s',
  async (failure) => {
    publishBotGroups([room])
    const pending = Promise.withResolvers<{ groups: BotGroup[] }>()
    rpc.mockImplementation(() => pending.promise)
    const refreshed = refreshBotHostGroups('local').catch(() => undefined)
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
    try {
      const opening = readBotGroupsForOpen('local')
      if (failure === 'rejects') {
        pending.reject(new Error('Group list unavailable'))
      } else {
        deadline.abort(new DOMException('Group list timed out', 'TimeoutError'))
      }
      await expect(opening).resolves.toBeUndefined()
    } finally {
      timeout.mockRestore()
      pending.resolve({ groups: [room] })
      await refreshed
    }
  }
)

it('opens a known room while an unrelated group refresh is still pending', async () => {
  publishBotGroups([room])
  const groups = Promise.withResolvers<{ groups: BotGroup[] }>()
  rpc.mockImplementation(() => groups.promise)
  const refresh = refreshBotHostGroups('local')
  const session = { structuredSession: { sessionId: GROUP_MEMBER, workspaceId: WT } }
  const opening = activateAiVaultStructuredSession(session)
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await main!.settle()
    expect(useAppStore.getState().getActiveTab('folder:research-home')?.entityId).toBe(
      'research-room'
    )
  } finally {
    groups.resolve({ groups: [room] })
    await Promise.all([refresh, opening])
  }
})

it('opens a saved thread by its id, keeps same-titled threads apart, and reuses their tabs', async () => {
  const saved: BotGroup = {
    ...room,
    threads: ['a', 'b'].map((id) => ({
      id,
      createdAt: 1,
      title: 'Same',
      members: [{ botId: 'researcher', sessionId: `bot-group-member-${id}` }]
    }))
  }
  publishBotGroups([saved])
  const home = 'folder:research-home'
  const front = () => useAppStore.getState().getActiveTab(home)
  await openBotGroup(saved, 'b')
  const first = front()
  expect(first?.entityId).toBe('b')
  await openBotGroup(saved, 'a')
  expect(front()?.entityId).toBe('a')
  await openBotGroup(saved)
  expect(front()?.entityId).toBe('research-room')
  await openBotGroup(saved, 'b')
  expect(front()?.id).toBe(first?.id)
  expect(useAppStore.getState().unifiedTabsByWorktree[home]).toHaveLength(3)
})

it('adds and focuses one fresh thread per request without bringing back closed room tabs', async () => {
  const home = 'folder:research-home'
  const front = () => useAppStore.getState().getActiveTab(home)!
  const rooms = () => useAppStore.getState().unifiedTabsByWorktree[home].map((tab) => tab.entityId)
  // Main answered the room's tab open or close and its frame is drawn.
  const answered = (roomId: string) =>
    new Promise<void>((resolve) => afterPendingEntityTabs(home, roomId, resolve))
  let group: BotGroup = {
    ...room,
    members: [...room.members, { botId: 'writer', sessionId: 'bot-group-member-writer' }]
  }
  rpc.mockImplementation(async (method) => {
    if (method === 'bots.groups.newThread') {
      const threads = group.threads ?? []
      const id = `thread-${threads.length + 1}`
      const members = group.members.map(({ botId }) => ({
        botId,
        sessionId: `bot-group-member-${botId}-${id}`
      }))
      group = { ...group, threads: [...threads, { id, createdAt: 1, members }] }
      return { group, threadId: id }
    }
    return { groups: [group] }
  })

  await openBotGroup(group)
  await answered('research-room')
  const original = front()
  await startBotGroupThread(group)
  await answered('thread-1')
  useAppStore.getState().closeUnifiedTab(original.id)
  await answered('research-room')
  await openBotGroup(group)
  await answered('research-room')
  useAppStore.getState().closeOtherTabs(front().id)
  await answered('thread-1')
  expect(rooms()).toEqual(['research-room'])

  await startBotGroupThread(group)
  await answered('thread-2')
  expect(rooms()).toEqual(['research-room', 'thread-2'])
  expect(front()).toMatchObject({ contentType: 'room', entityId: 'thread-2' })

  await startBotGroupThread(group)
  await answered('thread-3')
  expect(rooms()).toEqual(['research-room', 'thread-2', 'thread-3'])
  expect(front()).toMatchObject({ contentType: 'room', entityId: 'thread-3' })
})

it('reuses a new thread opened from the group before its first layout frame arrives', async () => {
  const home = 'folder:research-home'
  const saved: BotGroup = {
    ...room,
    threads: [
      {
        id: 'fresh',
        createdAt: 1,
        members: [{ botId: 'researcher', sessionId: 'bot-group-member-fresh' }]
      }
    ]
  }
  rpc.mockResolvedValueOnce({ group: saved, threadId: 'fresh' }).mockResolvedValueOnce({
    groups: [saved]
  })
  await openBotGroup(room)
  await main!.settle()

  layoutApplyTestTransport.answerWith('pending')
  await startBotGroupThread(room)
  await openBotGroup(saved, 'fresh')
  layoutApplyTestTransport.answerWith('apply')
  layoutApplyTestTransport.answerPending()
  await main!.settle()

  const state = useAppStore.getState()
  const tabs = state.unifiedTabsByWorktree[home]
  expect(tabs.map((tab) => tab.entityId)).toEqual(['research-room', 'fresh'])
  expect(state.getActiveTab(home)?.id).toBe(tabs[1].id)
})

it('refreshes a stale host catalog on a miss and opens the newly listed group thread', async () => {
  publishBotGroups([room])
  const threadMember = 'bot-group-member-new-thread'
  const updatedRoom: BotGroup = {
    ...room,
    revision: 2,
    threads: [
      {
        id: 'thread-1',
        title: 'Follow-up',
        createdAt: 2,
        members: [{ botId: 'researcher', sessionId: threadMember }]
      }
    ]
  }
  rpc.mockResolvedValue({ groups: [updatedRoom] })

  const opened = await activateAiVaultStructuredSession(
    { structuredSession: { sessionId: threadMember, workspaceId: WT } },
    undefined,
    { kind: 'local' }
  )
  await main!.settle()

  expect(opened).toBe(true)
  expect(rpc.mock.calls).toEqual([['bots.groups.list']])
  expect(useAppStore.getState().getActiveTab('folder:research-home')?.entityId).toBe('thread-1')
})

it('never falls through to the raw member chat on a miss and retries cleanly', async () => {
  publishBotGroups([room])
  const missingMember = 'bot-group-member-unlisted'
  const unavailable =
    vi.fn<(agent?: string, context?: { detail?: string; retry?: () => void }) => void>()
  rpc.mockResolvedValueOnce({ groups: [room] })

  const opened = await activateAiVaultStructuredSession(
    { structuredSession: { sessionId: missingMember, workspaceId: WT }, agent: 'codex' },
    {
      deps: {
        activate: vi.fn(),
        tabs: () => [],
        refresh: async () => {},
        reveal: async () => 'gone',
        unavailable,
        gone: vi.fn(),
        hostCannotOpen: vi.fn()
      },
      retry: () =>
        activateAiVaultStructuredSession(
          { structuredSession: { sessionId: missingMember, workspaceId: WT }, agent: 'codex' },
          undefined,
          { kind: 'local' }
        )
    },
    { kind: 'local' }
  )

  expect(opened).toBe(false)
  expect(rpc.mock.calls).toEqual([['bots.groups.list']])
  expect(unavailable).toHaveBeenCalledWith(
    'codex',
    expect.objectContaining({ detail: 'Group room not found.', retry: expect.any(Function) })
  )

  const addedRoom: BotGroup = {
    ...room,
    id: 'added-room',
    folderWorkspaceId: 'added-home',
    members: [{ botId: 'researcher', sessionId: missingMember }]
  }
  rpc.mockResolvedValueOnce({ groups: [room, addedRoom] })
  unavailable.mock.calls[0][1]?.retry?.()
  await vi.waitFor(() =>
    expect(useAppStore.getState().getActiveTab('folder:added-home')?.entityId).toBe('added-room')
  )
})

it('handles BotGroupRoomUnavailableError without rejecting and respects abort without toasting', async () => {
  publishBotGroups([room])
  const unavailable = vi.fn()
  const feedbackDeps = {
    activate: vi.fn(),
    tabs: () => [],
    refresh: async () => {},
    reveal: async () => 'gone' as const,
    unavailable,
    gone: vi.fn(),
    hostCannotOpen: vi.fn()
  }

  activateFolder.mockReturnValueOnce({
    refused: { reason: 'workspace-missing', failureNotified: false }
  })
  rpc.mockResolvedValueOnce({ groups: [room] })
  await expect(
    activateAiVaultStructuredSession(
      { structuredSession: { sessionId: GROUP_MEMBER, workspaceId: WT } },
      { deps: feedbackDeps, retry: async () => {} },
      { kind: 'local' }
    )
  ).resolves.toBe(false)
  expect(unavailable).toHaveBeenCalledTimes(1)

  activateFolder.mockReturnValueOnce({
    refused: { reason: 'path-blocked', failureNotified: true }
  })
  await expect(
    activateAiVaultStructuredSession(
      { structuredSession: { sessionId: GROUP_MEMBER, workspaceId: WT } },
      { deps: feedbackDeps, retry: async () => {} },
      { kind: 'local' }
    )
  ).resolves.toBe(false)
  expect(unavailable).toHaveBeenCalledTimes(1)

  const pending = Promise.withResolvers<{ groups: BotGroup[] }>()
  rpc.mockImplementationOnce(() => pending.promise)
  const missingMember = 'bot-group-member-aborted'
  const abort = new AbortController()
  const aborted = activateAiVaultStructuredSession(
    { structuredSession: { sessionId: missingMember, workspaceId: WT } },
    { deps: { ...feedbackDeps, signal: abort.signal }, retry: async () => {} },
    { kind: 'local' }
  )
  const sibling = activateAiVaultStructuredSession(
    { structuredSession: { sessionId: missingMember, workspaceId: WT } },
    undefined,
    { kind: 'local' }
  )
  abort.abort()
  await expect(aborted).resolves.toBe(false)
  expect(unavailable).toHaveBeenCalledTimes(1)

  pending.resolve({
    groups: [{ ...room, members: [{ botId: 'researcher', sessionId: missingMember }] }]
  })
  await expect(sibling).resolves.toBe(true)
  await main!.settle()
  expect(useAppStore.getState().getActiveTab('folder:research-home')?.entityId).toBe(
    'research-room'
  )
})

it('routes /resume picks of a group member session through room opening even when the catalog is stale', async () => {
  publishBotGroups([])
  rpc.mockResolvedValue({ groups: [room] })
  const dismiss = vi.fn()
  const currentTab = useAppStore.getState().createUnifiedTab(WT, 'agent-session', {
    entityId: 'bot-home-chat',
    label: 'Home',
    agentSessionAgent: 'codex'
  })
  await main!.settle()

  const resumed = resumeAiVaultSessionHere({
    session: {
      id: 'row-1',
      executionHostId: 'local',
      agent: 'codex',
      sessionId: GROUP_MEMBER,
      title: 'Research',
      cwd: '/tmp/home',
      branch: null,
      model: null,
      filePath: '/tmp/home/session.jsonl',
      codexHome: null,
      createdAt: null,
      updatedAt: null,
      modifiedAt: new Date(1).toISOString(),
      messageCount: 1,
      totalTokens: 0,
      previewMessages: [],
      queuedMessageCount: 0,
      subagentTranscriptCount: 0,
      resumeCommand: '',
      subagent: null,
      structuredSession: { sessionId: GROUP_MEMBER, workspaceId: WT }
    },
    here: {
      tabId: currentTab.id,
      workspaceId: WT,
      agent: 'codex',
      dismiss,
      confirm: vi.fn(async () => true)
    },
    actions: { canJumpToOriginalPane: false, resumeInNewChatWorkspaceId: null },
    jump: vi.fn()
  })

  expect(resumed).not.toBe(false)
  await resumed
  await main!.settle()
  expect(dismiss).toHaveBeenCalledTimes(1)
  expect(rpc.mock.calls).toEqual([['bots.groups.list']])
  expect(useAppStore.getState().getActiveTab('folder:research-home')?.entityId).toBe(
    'research-room'
  )
  expect(useAppStore.getState().getTab(currentTab.id)).toBeDefined()
})

const NOW = 1_700_000_000_000

it('clears close intents recorded before reveal began under any tab id, keeping later ones', async () => {
  const owner = captureWebSessionIntentOwner(ENV)
  const canonicalTabId = `agent-session:${CHAT}`
  const reopenedTabId = 'agent-chat-tab-v1-6f2a4a9e-2e2e-4f43-9b7f-2c4d9b0e1a2b'
  const otherChatTabId = 'agent-chat-tab-v1-0d0c6a43-5f0e-4c7b-9a51-8e2f3b1c9d47'
  const duringProbeTabId = 'agent-chat-tab-v1-3c1e8f20-91b4-4d6a-a7c2-5e9f0b8d4a16'
  const duringRpcTabId = 'agent-chat-tab-v1-0b9d1d6e-7d1b-4a6b-8b4c-6f6d0f2b0f31'
  recordWebSessionCloseIntent(owner, WT, canonicalTabId, NOW, CHAT)
  // An earlier reopen's close names its own tab id, which the reveal reply does not.
  recordWebSessionCloseIntent(owner, WT, reopenedTabId, NOW, CHAT)
  recordWebSessionCloseIntent(owner, WT, otherChatTabId, NOW, 'other-chat')
  const probeStarted = Promise.withResolvers<void>()
  const probe = Promise.withResolvers<boolean>()
  capabilityProbe.mockImplementationOnce(() => {
    probeStarted.resolve()
    return probe.promise
  })
  const rpcStarted = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<unknown>()
  rpc.mockImplementation((method) => {
    expect(method).toBe('agentSession.reveal')
    rpcStarted.resolve()
    return reply.promise
  })

  const reveal = revealStructuredSession({ worktreeId: WT, sessionId: CHAT, target: PAIRED })
  await probeStarted.promise
  recordWebSessionCloseIntent(owner, WT, duringProbeTabId, NOW, CHAT)
  probe.resolve(true)
  await rpcStarted.promise
  recordWebSessionCloseIntent(owner, WT, duringRpcTabId, NOW, CHAT)
  reply.resolve({ ok: true, sessionId: CHAT, workspaceId: WT, agent: 'codex' })

  expect(await reveal).toEqual({ sessionId: CHAT, worktreeId: WT, agent: 'codex' })
  expect(isWebSessionCloseIntentPending(owner, WT, canonicalTabId, NOW)).toBe(false)
  expect(isWebSessionCloseIntentPending(owner, WT, reopenedTabId, NOW)).toBe(false)
  expect(isWebSessionCloseIntentPending(owner, WT, otherChatTabId, NOW)).toBe(true)
  expect(isWebSessionCloseIntentPending(owner, WT, duringProbeTabId, NOW)).toBe(true)
  expect(isWebSessionCloseIntentPending(owner, WT, duringRpcTabId, NOW)).toBe(true)
})

async function drawLocalChat(sessionId: string): Promise<TabsDrawnFromMain> {
  main?.close()
  useAppStore.setState({ worktreesByRepo: { repo: [makeWorktree({ id: WT, repoId: 'repo' })] } })
  useAppStore.getState().createUnifiedTab(WT, 'agent-session', {
    entityId: sessionId,
    label: sessionId,
    agentSessionAgent: 'codex',
    executionHostId: 'local'
  })
  main = await drawTabsFromMain(useAppStore)
  return main
}

const openLocalChat = () =>
  openDesktopStructuredSession(
    { kind: 'history', structuredSession: { sessionId: CHAT, workspaceId: WT } },
    { target: { kind: 'local' } }
  )

it.each([
  { closedDuringReveal: false, kind: 'opened' },
  { closedDuringReveal: true, kind: 'failed' }
])(
  'reopens a closed local chat unless it is closed again during the reveal ($closedDuringReveal)',
  async ({ closedDuringReveal, kind }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    const drawn = await drawLocalChat(CHAT)
    const owner = captureWebSessionIntentOwner(LOCAL_STRUCTURED_SESSION_OWNER)
    rpc.mockImplementation(async (method) => {
      if (method === 'agentSession.reveal') {
        if (closedDuringReveal) {
          recordWebSessionCloseIntent(owner, WT, `agent-session:${CHAT}`, NOW, CHAT)
        }
        return { ok: true, sessionId: CHAT, workspaceId: WT, agent: 'codex' }
      }
      return method === 'session.tabs.list' ? listedChat(CHAT) : located(CHAT)
    })
    useAppStore.getState().closeUnifiedTab(useAppStore.getState().getActiveTab(WT)!.id)
    await drawn.settle()

    expect(await openLocalChat()).toMatchObject({ kind })
    expect(useAppStore.getState().getActiveTab(WT)?.entityId).toBe(
      closedDuringReveal ? undefined : CHAT
    )
  }
)

it('waits for the layout frame that draws a revealed local chat', async () => {
  const drawn = await drawLocalChat('other-chat')
  const revealed = Promise.withResolvers<void>()
  rpc.mockImplementation(async (method) => {
    if (method === 'agentSession.reveal') {
      revealed.resolve()
      return { ok: true, sessionId: CHAT, workspaceId: WT, agent: 'codex', frameSeq: 1 }
    }
    return method === 'session.tabs.list' ? listedChat(CHAT) : located(CHAT)
  })

  const opening = openLocalChat()
  await revealed.promise
  await drawn.settle()
  await layoutApplyTestTransport.call({
    command: { type: 'openAgentSessionTab', workspace: WT, sessionId: CHAT, agent: 'codex' }
  })

  expect(await opening).toMatchObject({ kind: 'opened' })
  expect(useAppStore.getState().getActiveTab(WT)?.entityId).toBe(CHAT)
})
