import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { workspaceChangedPayloadSchema } from '#shared/plugins/events/plugin-events'
import type {
  AgentHookStatusRowIdentity,
  AgentHookStatusRowMutation
} from '../../agent-hooks/server/rows/status-subscribers'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import type { PluginActiveTab } from '../workers/host-api/plugin-workspace-projection'
import { watchPluginWorkspaceContext } from './plugin-runtime-binding'

type Emitted = {
  workspace?: string
  terminal?: string
  session?: string
}

const DEBOUNCE_PASSED_MS = 200

function workspace(worktreeId: string) {
  return { worktreeId, path: `/${worktreeId}`, branch: 'main', displayName: worktreeId }
}

/** Starts the watcher over a delegate, and gives the test each signal Orca would send it. */
function watch(delegate: Partial<PluginRuntimeDelegate>) {
  const emitted: Emitted[] = []
  const previous: (string | undefined)[] = []
  let reads = 0
  let wants = true
  const listeners = {
    session: (): void => {},
    tabs: (_worktreeId: string): void => {},
    rows: (_mutation: AgentHookStatusRowMutation): void => {}
  }
  const resolve = delegate.resolveActiveWorktreeContext ?? (async () => workspace('wt'))
  const stop = watchPluginWorkspaceContext({
    delegate: {
      listTerminals: async () => ({ terminals: [] }),
      readActiveTab: () => null,
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false }),
      ...delegate,
      resolveActiveWorktreeContext: () => {
        reads++
        return resolve()
      }
    },
    events: {
      wantsEvent: () => wants,
      emitEvent: (_event, payload, previousRead) => {
        previous.push(
          previousRead === undefined
            ? undefined
            : workspaceChangedPayloadSchema.parse(previousRead).context?.displayName
        )
        const { context } = workspaceChangedPayloadSchema.parse(payload)
        emitted.push({
          workspace: context?.displayName,
          terminal: context?.activeTerminalId,
          session: context?.activeSessionId
        })
      }
    },
    onSessionWritten: (listener) => {
      listeners.session = listener
      return () => {}
    },
    onStateWritten: () => () => {},
    onTabSelectionChanged: (listener) => {
      listeners.tabs = listener
      return () => {}
    },
    onAgentRowChanged: (listener) => {
      listeners.rows = listener
      return () => {}
    }
  })
  const settle = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(DEBOUNCE_PASSED_MS)
  }
  return {
    emitted,
    previous,
    reads: () => reads,
    setWants: (value: boolean) => {
      wants = value
    },
    sessionWritten: async () => {
      listeners.session()
      await settle()
    },
    tabSelectionChanged: async (worktreeId: string) => {
      listeners.tabs(worktreeId)
      await settle()
    },
    rowChanged: async (...mutations: AgentHookStatusRowMutation[]) => {
      for (const mutation of mutations) {
        listeners.rows(mutation)
      }
      await settle()
    },
    stop
  }
}

/** A read that waits until the test lets it finish. */
function slowRead<T>(value: () => T) {
  let finish: () => void = () => {}
  const promise = new Promise<T>((resolve) => {
    finish = () => resolve(value())
  })
  return { promise, finish }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

// Which subscribers hear each read is decided at delivery (plugin-workspace-change-delivery.test.ts).
it('emits the context after each tab switch, a chat in front included', async () => {
  let front: PluginActiveTab | null = { type: 'terminal', paneKey: 'tab-1:leaf-1' }
  const watcher = watch({
    listTerminals: async () => ({
      terminals: [{ handle: 'term-1', title: null, tabId: 'tab-1', leafId: 'leaf-1' }]
    }),
    readActiveTab: () => front,
    listAgentStatuses: () =>
      ['chat-a', 'chat-b'].map((chat) => ({
        paneKey: chatPaneKey(chat),
        worktreeId: 'wt',
        state: 'done' as const,
        stateStartedAt: 1,
        providerSession: { id: `session-of-${chat}` }
      }))
  })
  const switchTo = async (tab: PluginActiveTab | null): Promise<void> => {
    front = tab
    await watcher.tabSelectionChanged('wt')
  }

  await switchTo(front)
  await switchTo(front)
  await switchTo({ type: 'agent-session', sessionId: 'chat-a' })
  await switchTo({ type: 'agent-session', sessionId: 'chat-b' })
  watcher.stop()

  expect(watcher.emitted).toEqual([
    { workspace: 'wt', terminal: 'term-1' },
    { workspace: 'wt', terminal: 'term-1' },
    { workspace: 'wt', session: 'session-of-chat-a' },
    { workspace: 'wt', session: 'session-of-chat-b' }
  ])
})

it('ignores a tab switch in a background workspace', async () => {
  const watcher = watch({})
  await watcher.sessionWritten()
  await watcher.tabSelectionChanged('another-workspace')
  watcher.stop()

  expect(watcher.reads()).toBe(1)
})

const row: AgentHookStatusRowIdentity = {
  paneKey: 'tab-1:leaf-1',
  worktreeId: 'wt',
  terminalHandle: 'term-1',
  agentType: 'claude',
  providerSession: { key: 'session_id', id: 'session-1' }
}

it.each<[string, AgentHookStatusRowMutation, boolean]>([
  ['a row appears', { before: null, after: row }, true],
  ['a row goes away', { before: row, after: null }, true],
  [
    'a row gets its first session',
    { before: { ...row, providerSession: undefined }, after: row },
    true
  ],
  [
    'a row moves to another session',
    { before: row, after: { ...row, providerSession: { key: 'session_id', id: 'session-2' } } },
    true
  ],
  [
    'a row moves to another pane',
    { before: row, after: { ...row, paneKey: 'tab-2:leaf-1' } },
    true
  ],
  [
    'a row moves to another workspace',
    { before: row, after: { ...row, worktreeId: 'wt-2' } },
    true
  ],
  [
    'a row gets another terminal',
    { before: row, after: { ...row, terminalHandle: 'term-2' } },
    true
  ],
  [
    'a dismissed row keeps only its resume identity, which the context skips',
    { before: row, after: { ...row, providerSessionOnly: true } },
    true
  ],
  ['a row only changes state or is republished', { before: row, after: row }, false],
  ['a row only changes agent', { before: row, after: { ...row, agentType: 'codex' } }, false],
  [
    'a row only names its session by another key',
    {
      before: row,
      after: { ...row, providerSession: { key: 'conversation_id', id: 'session-1' } }
    },
    false
  ]
])('re-reads the context only when the session can move: %s', async (_case, mutation, rereads) => {
  const watcher = watch({})
  await watcher.sessionWritten()
  await watcher.rowChanged(mutation)
  watcher.stop()

  expect(watcher.reads()).toBe(rereads ? 2 : 1)
})

it('reads once for a burst of agent row changes', async () => {
  const watcher = watch({})
  await watcher.rowChanged(
    { before: null, after: row },
    { before: row, after: { ...row, terminalHandle: 'term-2' } },
    { before: row, after: null }
  )
  watcher.stop()

  expect(watcher.reads()).toBe(1)
})

it('emits the new session when the chat in front gets one', async () => {
  let sessionId: string | undefined
  const chat = chatPaneKey('chat-a')
  const watcher = watch({
    readActiveTab: () => ({ type: 'agent-session', sessionId: 'chat-a' }),
    listAgentStatuses: () => [
      {
        paneKey: chat,
        worktreeId: 'wt',
        state: 'working' as const,
        stateStartedAt: 1,
        ...(sessionId ? { providerSession: { id: sessionId } } : {})
      }
    ]
  })

  await watcher.sessionWritten()
  sessionId = 'session-1'
  await watcher.rowChanged({
    before: { paneKey: chat, worktreeId: 'wt' },
    after: {
      paneKey: chat,
      worktreeId: 'wt',
      providerSession: { key: 'session_id', id: 'session-1' }
    }
  })
  watcher.stop()

  expect(watcher.emitted).toEqual([{ workspace: 'wt' }, { workspace: 'wt', session: 'session-1' }])
})

it('drops a slow read that a newer one overtook, and still follows tab switches after it', async () => {
  let focused = 'wt-a'
  let paneKey = 'tab-1:leaf-1'
  const slow = slowRead(() => workspace('wt-a'))
  const watcher = watch({
    resolveActiveWorktreeContext: () =>
      focused === 'wt-a' ? slow.promise : Promise.resolve(workspace(focused)),
    listTerminals: async () => ({
      terminals: ['leaf-1', 'leaf-2'].map((leafId) => ({
        handle: `term-${leafId}`,
        title: null,
        tabId: 'tab-1',
        leafId
      }))
    }),
    readActiveTab: () => ({ type: 'terminal', paneKey })
  })

  await watcher.sessionWritten()
  focused = 'wt-b'
  await watcher.sessionWritten()
  slow.finish()
  await vi.advanceTimersByTimeAsync(0)
  paneKey = 'tab-1:leaf-2'
  await watcher.tabSelectionChanged('wt-b')
  watcher.stop()

  expect(watcher.emitted).toEqual([
    { workspace: 'wt-b', terminal: 'term-leaf-1' },
    { workspace: 'wt-b', terminal: 'term-leaf-2' }
  ])
})

it('drops a read that finishes after its subscribers left', async () => {
  let focused = 'wt-a'
  const slow = slowRead(() => workspace('wt-a'))
  const watcher = watch({
    resolveActiveWorktreeContext: () =>
      focused === 'wt-a' ? slow.promise : Promise.resolve(workspace(focused))
  })

  await watcher.sessionWritten()
  watcher.setWants(false)
  await watcher.sessionWritten()
  watcher.setWants(true)
  focused = 'wt-b'
  slow.finish()
  await vi.advanceTimersByTimeAsync(0)
  await watcher.sessionWritten()
  watcher.stop()

  // Workspace A was out of date by the time its read finished.
  expect(watcher.emitted).toEqual([{ workspace: 'wt-b' }])
})

it('sends nothing for a read that finishes after the watcher stops', async () => {
  const slow = slowRead(() => workspace('wt'))
  const watcher = watch({ resolveActiveWorktreeContext: () => slow.promise })

  await watcher.sessionWritten()
  watcher.stop()
  slow.finish()
  await vi.advanceTimersByTimeAsync(0)

  expect(watcher.emitted).toEqual([])
})

it('passes each emit the previous read, and none after subscribers left', async () => {
  let focused = 'wt-a'
  const watcher = watch({ resolveActiveWorktreeContext: async () => workspace(focused) })

  await watcher.sessionWritten()
  focused = 'wt-b'
  await watcher.sessionWritten()
  watcher.setWants(false)
  await watcher.sessionWritten()
  watcher.setWants(true)
  await watcher.sessionWritten()
  watcher.stop()

  expect(watcher.previous).toEqual([undefined, 'wt-a', undefined])
})
