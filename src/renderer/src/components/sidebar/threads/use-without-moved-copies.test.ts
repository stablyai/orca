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

const makeClosedRow = (
  chat: string,
  host: SavedThread['host'],
  workspace: string,
  done = false
): SidebarThread => {
  const pane = chatPaneKey(chat)
  const key = settledThreadKey({ host, workspace, agent: 'claude', chat, provider: null, pane })
  const saved: SavedThread = {
    key,
    host,
    workspace,
    agent: 'claude',
    title: chat,
    at: 1,
    chat,
    provider: null,
    pane,
    ...(done ? { done: true, completionAt: 2 } : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: useWithoutMovedCopies only reads paneKey and saved.
  return { paneKey: `history:${key}`, paneTitle: chat, saved } as SidebarThread
}

const makeOpenRow = (chat: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: useWithoutMovedCopies only reads paneKey and saved.
  ({ paneKey: chatPaneKey(chat), paneTitle: chat }) as SidebarThread

const movedNote = (
  sessionId: string,
  installationId: string,
  targetSessionId: string,
  label = 'Office',
  workspaceId = 'repo::/local/work'
): AgentSessionConversationName => ({
  sessionId,
  conversationName: sessionId,
  movedTo: { state: 'moved', label, workspaceId, installationId, sessionId: targetSessionId }
})

const emitSnapshot = (hostKey: string, conversationNames: AgentSessionConversationName[]) =>
  act(() =>
    subscriptions.get(hostKey)?.[0]?.onEvent({
      type: 'snapshot',
      sessions: [],
      namingActiveSessionIds: [],
      conversationNames
    })
  )

function makeHistory(
  open: SidebarThread[],
  closedOpen: SidebarThread[],
  closedDone: SidebarThread[] = []
): ReturnType<typeof useThreadHistory> {
  const openSet = new Set(open.map((r) => r.paneKey))
  const byPane = new Map([...closedOpen, ...closedDone].map((r) => [r.paneKey, r.saved!] as const))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: useWithoutMovedCopies only reads threads, doneThreads, listed, and closed.
  return {
    threads: open,
    doneThreads: [],
    listed: (paneKey: string) => openSet.has(paneKey),
    closed: {
      threads: closedOpen,
      doneThreads: closedDone,
      records: { get: (pane: string) => byPane.get(pane), values: () => byPane.values() }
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
          const idx = subscriptions.get(key)?.indexOf(entry) ?? -1
          if (idx !== -1) {
            subscriptions.get(key)?.splice(idx, 1)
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

const flush = () => act(async () => void (await Promise.resolve()))
const titles = (rows: SidebarThread[]) => rows.map((r) => r.paneTitle)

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
  await flush()
  expect(subscribeStatus).toHaveBeenCalledTimes(1)
  expect(subscribeStatus.mock.calls[0]?.[0]).toEqual({ kind: 'local' })

  emitSnapshot('local', [
    movedNote(
      'basket-local',
      'office-install',
      'basket-office',
      'Office',
      'repo::/office/QA/basket'
    ),
    movedNote('plain-local', 'office-install', 'plain-office', 'Office', 'repo::/office/QA/plain')
  ])
  expect(titles(result.current.threads)).toEqual(['basket-office', 'plain-office'])
  expect(titles(result.current.closed.threads)).toEqual(['recovery-local'])
  expect(result.current.closed.doneThreads).toEqual([])

  // Unpairing the destination computer brings the moved local copies back.
  act(() => useAppStore.setState({ runtimeEnvironments: [] }))
  expect(titles(result.current.closed.threads)).toEqual(['basket-local', 'recovery-local'])
  expect(titles(result.current.closed.doneThreads)).toEqual(['plain-local'])
})

it('does not subscribe to a disconnected remote host for closed rows, and subscribes once connected', async () => {
  const history = makeHistory(
    [],
    [makeClosedRow('office-source', 'runtime:office', 'repo::/office/work')]
  )
  const { result } = renderHook(() => useWithoutMovedCopies(history))
  await flush()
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
  await flush()
  await flush()
  expect(subscribeStatus).toHaveBeenCalledTimes(1)
  expect(subscribeStatus.mock.calls[0]?.[0]).toEqual({
    kind: 'environment',
    environmentId: 'office'
  })

  emitSnapshot('environment:office', [
    movedNote('office-source', 'local-install', 'local-dest', 'Local')
  ])
  expect(result.current.closed.threads).toEqual([])
})

it('does not activate a local status feed when no other computer is paired', async () => {
  useAppStore.setState({ runtimeEnvironments: [] })
  let reads = 0
  const rows = Array.from({ length: 300 }, (_, i) => {
    const row = makeClosedRow(`ordinary-${i}`, 'local', 'repo::/local/work')
    const saved = { ...row.saved! }
    Object.defineProperty(saved, 'chat', { get: () => ((reads += 1), `ordinary-${i}`) })
    return { ...row, saved }
  })
  const history = makeHistory([], rows)
  const { result } = renderHook(() => useWithoutMovedCopies(history))
  await flush()
  expect(reads).toBe(0)
  expect(subscribeStatus).not.toHaveBeenCalled()
  expect(result.current).toBe(history)
})

it('keeps a local chat moved A -> B -> A hidden after unpairing B and restarting with no open tabs', async () => {
  const closed = [
    makeClosedRow('local-a', 'local', 'repo::/local/work'),
    makeClosedRow('local-a-back', 'local', 'repo::/local/work')
  ]
  const first = renderHook(() => useWithoutMovedCopies(makeHistory([], closed)))
  await flush()
  emitSnapshot('local', [movedNote('local-a', 'local-install', 'local-a-back', 'Local')])
  expect(titles(first.result.current.closed.threads)).toEqual(['local-a-back'])
  first.unmount()

  // Unpair B, close all tabs, and restart (in-memory state cleared, persisted local redirect survives).
  const restart = () => {
    resetStructuredAgentSessionStatusFeedsForTests()
    resetMovedChatsForTests(true)
    subscriptions.clear()
    subscribeStatus.mockClear()
  }
  restart()
  useAppStore.setState({ runtimeEnvironments: [] })
  const restarted = renderHook(() => useWithoutMovedCopies(makeHistory([], closed)))
  await flush()
  expect(titles(restarted.result.current.closed.threads)).toEqual(['local-a-back'])

  // Offline B -> A' redirect where persisted map still pointed at B until local feed refreshes.
  restarted.unmount()
  localStorage.setItem('orca:local-moved-chats:v1', JSON.stringify({ 'local-a': 'office-install' }))
  restart()
  const offline = renderHook(() => useWithoutMovedCopies(makeHistory([], closed)))
  await flush()
  expect(subscribeStatus).toHaveBeenCalledTimes(1)
  expect(titles(offline.result.current.closed.threads)).toEqual(['local-a', 'local-a-back'])
  emitSnapshot('local', [movedNote('local-a', 'local-install', 'local-a-back', 'Local')])
  expect(titles(offline.result.current.closed.threads)).toEqual(['local-a-back'])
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
