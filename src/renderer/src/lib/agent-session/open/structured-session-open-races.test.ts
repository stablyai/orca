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
import { refreshBotHostGroups } from '../../bot-group-list'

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

function located(sessionId: string) {
  return { location: { kind: 'chat', sessionId, worktreeId: WT } }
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

  const opening = openDesktopStructuredSession(
    { kind: 'notification', sessionId: CHAT, worktreeId: WT },
    { target: PAIRED }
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
  await opening

  expect(useAppStore.getState().activeWorktreeId).toBe('repo::/new-selection')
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
