import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  ENV,
  WT,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import type * as RuntimeCapabilityProof from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type * as WorktreeActivation from '@/lib/workspace/activation/worktree-activation'
import {
  activateAiVaultStructuredSession,
  openDesktopStructuredSession
} from './activate-ai-vault-structured-session'
import { readBotGroupsForOpen, refreshBotHostGroups } from '../../bot-group-list'
import { publishBotGroups } from '../../bot-group-catalog-snapshot'

const rpc = vi.hoisted(() => vi.fn<(method: string) => Promise<unknown>>())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_host: unknown, method: string) => rpc(method),
  callRuntimeRpcResponse: async (_host: unknown, method: string) => ({
    ok: true,
    result: await rpc(method)
  })
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', async (load) => ({
  ...(await load<typeof RuntimeCapabilityProof>()),
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock('@/lib/workspace/activation/worktree-activation', async (load) => ({
  ...(await load<typeof WorktreeActivation>()),
  activateAndRevealWorktree: (worktreeId: string) => selectWorkspace(worktreeId),
  activateAndRevealFolderWorkspaceWithOutcome: (id: string) => {
    selectWorkspace(`folder:${id}`)
    return { opened: { primaryTabId: null } }
  }
}))

const CHAT = 'chat-without-tab'
const PAIRED = { kind: 'environment', environmentId: ENV } as const
const GROUP_MEMBER = 'bot-group-member-researcher'
const room: BotGroup = {
  id: 'research-room',
  name: 'Research',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'research-room',
  folderWorkspaceId: 'research-home',
  replyMode: { kind: 'mentions' },
  members: [{ botId: 'researcher', sessionId: GROUP_MEMBER }]
}

function selectWorkspace(worktreeId: string) {
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeWorkspaceKey: null,
    activeView: 'terminal'
  })
}

function located(sessionId: string, worktreeId = WT) {
  return { location: { kind: 'chat', sessionId, worktreeId } }
}

function listedChat(sessionId: string) {
  return makeSnapshot(
    [
      {
        type: 'agent-session',
        id: `agent-session:${sessionId}`,
        sessionId,
        title: 'Restored chat',
        agent: 'codex',
        isActive: true
      }
    ],
    { snapshotVersion: 2 }
  )
}

beforeEach(() => {
  resetWebSessionTabsSyncTestState()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ fetchFolderWorkspaces: async () => {} })
  selectWorkspace(WT)
  rpc.mockReset()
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
  const revealStarted = Promise.withResolvers<void>()
  const reveal = Promise.withResolvers<unknown>()
  rpc.mockImplementation(async (method) => {
    if (method === 'orchestration.partyLocation') {
      return located(CHAT)
    }
    if (method === 'agentSession.reveal') {
      revealStarted.resolve()
      return reveal.promise
    }
    return makeSnapshot([])
  })

  const opening = activateAiVaultStructuredSession(
    { structuredSession: { sessionId: CHAT, workspaceId: WT } },
    undefined,
    PAIRED
  )
  await revealStarted.promise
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

  const state = useAppStore.getState()
  expect(state.activeWorktreeId).toBe('folder:research-home')
  expect(state.getActiveTab('folder:research-home')?.entityId).toBe('research-room')
  expect(rpc.mock.calls).toEqual([['bots.groups.list']])
})

it('uses the history row’s paired host and opens its room when a newer group read wins', async () => {
  const older = Promise.withResolvers<{ groups: BotGroup[] }>()
  const host = 'runtime:web-env-1'
  const pairedRoom = { ...room, id: 'paired-room', folderWorkspaceId: 'paired-room-home' }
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
    expect(useAppStore.getState().getActiveTab('folder:research-home')?.entityId).toBe(
      'research-room'
    )
  } finally {
    groups.resolve({ groups: [room] })
    await Promise.all([refresh, opening])
  }
})
