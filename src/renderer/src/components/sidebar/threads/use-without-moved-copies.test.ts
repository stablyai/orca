// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  AgentSessionConversationName,
  AgentSessionStatusEvent
} from '#shared/agent-session/agent-session-wire'
import { applyAgentSessionConversationNames } from '#shared/agent-session/conversation-naming/agent-session-conversation-names'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { runtimeEnvironmentStatusFromSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import { useAppStore } from '@/store'
import { resetMovedChatsForTests } from '@/runtime/native-chat/status/moved-chats'
import { resetStructuredAgentSessionStatusFeedsForTests } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { useThreadHistory } from './thread-history'
import { settledThreadKey } from './thread-keys'
import type { SavedThread, SidebarThread } from './thread-record'
import { useWithoutMovedCopies } from './use-without-moved-copies'

type StatusHandler = (event: AgentSessionStatusEvent) => void

const subscriptions = new Map<string, { target: RuntimeClientTarget; onEvent: StatusHandler }[]>()
const { subscribeStatus } = vi.hoisted(() => ({ subscribeStatus: vi.fn() }))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: subscribeStatus
}))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))

const targetKey = (target: RuntimeClientTarget) =>
  target.kind === 'local' ? 'local' : `environment:${target.environmentId}`

const initial = useAppStore.getState()

function makeClosedRow(
  chat: string,
  host: SavedThread['host'],
  workspace: string,
  done = false
): SidebarThread {
  const saved: SavedThread = {
    key: settledThreadKey({
      host,
      workspace,
      agent: 'claude',
      chat,
      provider: null,
      pane: chatPaneKey(chat)
    }),
    host,
    workspace,
    agent: 'claude',
    title: chat,
    at: 1,
    chat,
    provider: null,
    pane: chatPaneKey(chat),
    ...(done ? { done: true, completionAt: 2 } : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: useWithoutMovedCopies only reads paneKey and saved.
  return {
    paneKey: `history:${saved.key}`,
    paneTitle: chat,
    saved
  } as SidebarThread
}

function makeOpenRow(chat: string): SidebarThread {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: useWithoutMovedCopies only reads paneKey and saved.
  return { paneKey: chatPaneKey(chat), paneTitle: chat } as SidebarThread
}

function makeHistory(
  open: SidebarThread[],
  closedOpen: SidebarThread[],
  closedDone: SidebarThread[] = []
): ReturnType<typeof useThreadHistory> {
  const openSet = new Set(open.map((row) => row.paneKey))
  const byPane = new Map(
    [...closedOpen, ...closedDone].map((row) => [row.paneKey, row.saved!] as const)
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: useWithoutMovedCopies only reads threads, doneThreads, listed, and closed.
  return {
    threads: open,
    doneThreads: [],
    listed: (paneKey: string) => openSet.has(paneKey),
    closed: {
      threads: closedOpen,
      doneThreads: closedDone,
      records: {
        get: (pane: string) => byPane.get(pane),
        values: () => byPane.values()
      }
    }
  } as never
}

beforeEach(() => {
  subscriptions.clear()
  subscribeStatus.mockReset()
  subscribeStatus.mockImplementation(
    async (target: RuntimeClientTarget, onEvent: StatusHandler) => {
      const key = targetKey(target)
      const list = subscriptions.get(key) ?? []
      const entry = { target, onEvent }
      list.push(entry)
      subscriptions.set(key, list)
      return {
        unsubscribe: () => {
          const current = subscriptions.get(key)
          if (current) {
            const index = current.indexOf(entry)
            if (index !== -1) {
              current.splice(index, 1)
            }
          }
        }
      }
    }
  )
  useAppStore.setState({
    ...initial,
    ownLineageInstallationId: 'local-install',
    runtimeEnvironmentCatalogHydrated: true,
    runtimeEnvironments: [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: environmentOfComputer only reads id and installationId.
      { id: 'office', installationId: 'office-install', name: 'Office' } as never
    ],
    runtimeStatusByEnvironmentId: new Map()
  })
})

afterEach(() => {
  cleanup()
  resetStructuredAgentSessionStatusFeedsForTests()
  resetMovedChatsForTests()
  useAppStore.setState(initial)
})

it('hides closed moved local source rows on remote-only reload with one host feed subscription', async () => {
  const history = makeHistory(
    [makeOpenRow('basket-office'), makeOpenRow('plain-office')],
    [
      makeClosedRow('basket-local', 'local', 'repo::/local/basket'),
      makeClosedRow('recovery-local', 'local', 'repo::/local/recovery')
    ],
    [makeClosedRow('plain-local', 'local', 'repo::/local/plain', true)]
  )
  const { result } = renderHook(() => useWithoutMovedCopies(history))

  await act(async () => {
    await Promise.resolve()
  })

  // One host-level subscription for all 3 closed local chats, never per-row.
  expect(subscribeStatus).toHaveBeenCalledTimes(1)
  expect(subscribeStatus.mock.calls[0]?.[0]).toEqual({ kind: 'local' })

  act(() => {
    subscriptions.get('local')?.[0]?.onEvent({
      type: 'snapshot',
      sessions: [],
      namingActiveSessionIds: [],
      conversationNames: [
        {
          sessionId: 'basket-local',
          conversationName: 'BASKET',
          movedTo: {
            state: 'moved',
            label: 'Office',
            workspaceId: 'repo::/office/QA/basket',
            installationId: 'office-install',
            sessionId: 'basket-office'
          }
        },
        {
          sessionId: 'plain-local',
          conversationName: 'PLAIN',
          movedTo: {
            state: 'moved',
            label: 'Office',
            workspaceId: 'repo::/office/QA/plain',
            installationId: 'office-install',
            sessionId: 'plain-office'
          }
        }
      ]
    })
  })

  expect(result.current.threads.map((row) => row.paneTitle)).toEqual([
    'basket-office',
    'plain-office'
  ])
  expect(result.current.closed.threads.map((row) => row.paneTitle)).toEqual(['recovery-local'])
  expect(result.current.closed.doneThreads).toEqual([])

  // Unpairing the destination computer brings the moved local copies back.
  act(() => {
    useAppStore.setState({ runtimeEnvironments: [] })
  })
  expect(result.current.closed.threads.map((row) => row.paneTitle)).toEqual([
    'basket-local',
    'recovery-local'
  ])
  expect(result.current.closed.doneThreads.map((row) => row.paneTitle)).toEqual(['plain-local'])
})

it('does not subscribe to a disconnected remote host for closed rows, and subscribes once connected', async () => {
  const history = makeHistory(
    [],
    [makeClosedRow('office-source', 'runtime:office', 'repo::/office/work')]
  )
  const { result } = renderHook(() => useWithoutMovedCopies(history))

  await act(async () => {
    await Promise.resolve()
  })
  expect(subscribeStatus).not.toHaveBeenCalled()

  act(() => {
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([
        [
          'office',
          runtimeEnvironmentStatusFromSnapshot({
            environmentId: 'office',
            pairingRevision: 1,
            sequence: 1,
            checkedAt: 1,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeHostConnectionStateForEntry only checks status presence.
            status: { runtimeId: 'rt-office', capabilities: [] } as never,
            verification: 'verified',
            transport: 'ready'
          })
        ]
      ])
    })
  })

  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(subscribeStatus).toHaveBeenCalledTimes(1)
  expect(subscribeStatus.mock.calls[0]?.[0]).toEqual({
    kind: 'environment',
    environmentId: 'office'
  })

  act(() => {
    subscriptions.get('environment:office')?.[0]?.onEvent({
      type: 'snapshot',
      sessions: [],
      namingActiveSessionIds: [],
      conversationNames: [
        {
          sessionId: 'office-source',
          conversationName: 'Office chat',
          movedTo: {
            state: 'moved',
            label: 'Local',
            workspaceId: 'repo::/local/work',
            installationId: 'local-install',
            sessionId: 'local-dest'
          }
        }
      ]
    })
  })

  expect(result.current.closed.threads).toEqual([])
})

it('does not activate a local status feed when no other computer is paired', async () => {
  useAppStore.setState({ runtimeEnvironments: [] })
  const history = makeHistory([], [makeClosedRow('ordinary-local', 'local', 'repo::/local/work')])
  const { result } = renderHook(() => useWithoutMovedCopies(history))

  await act(async () => {
    await Promise.resolve()
  })

  expect(subscribeStatus).not.toHaveBeenCalled()
  expect(result.current).toBe(history)
})

it('accepts a movedFrom-only naming update after host upgrade', () => {
  const names = new Map<string, AgentSessionConversationName>()
  const send = (note: AgentSessionConversationName) =>
    applyAgentSessionConversationNames(names, {
      type: 'snapshot',
      sessions: [],
      namingActiveSessionIds: [],
      conversationNames: [note]
    })
  send({ sessionId: 'dest', conversationName: 'Chat' })
  expect(send({ sessionId: 'dest', conversationName: 'Chat', movedFrom: 'old-src' })).toHaveLength(
    1
  )
  expect(names.get('dest')?.movedFrom).toBe('old-src')
})
