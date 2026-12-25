import { afterEach, expect, it } from 'vitest'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../../../claude/claude-stream-json-connection'
import { ClaudeStructuredSessionAdapter } from '../../../../claude/structured/claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../../../../claude/structured/launch/claude-structured-launch-resolution'
import { startStructuredAgentSessionLiveRead } from '../../../../../shared/agent-session/view/live-read/structured-agent-session-live-read'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

/** The real host and Claude adapter over a scripted CLI that echoes each prompt it is sent. */
async function claudeChat(heldUnpublished?: () => ReadonlySet<string> | undefined) {
  let handlers: ClaudeStreamJsonConnectionHandlers = {}
  const exitVerdict: ClaudeStreamJsonConnection['exitVerdict'] = { root: 'live', tree: 'live' }
  const connection: ClaudeStreamJsonConnection = {
    pid: 4242,
    spawned: Promise.resolve(),
    closed: false,
    exitVerdict,
    send: async (message, beforeDispatch) => {
      await beforeDispatch?.()
      if (message.type === 'user') {
        queueMicrotask(() => handlers.onMessage?.({ ...message, isReplay: true }))
      }
    },
    close: async () => {
      if (exitVerdict.root === 'exited') {
        return true
      }
      exitVerdict.root = 'exited'
      exitVerdict.tree = 'exited'
      handlers.onExit?.(new Error('closed'), { expected: true })
      return true
    },
    interrupt: async () => undefined,
    cancelAsyncMessage: async () => false,
    setModel: async () => {},
    setPermissionMode: async () => {},
    applyFlagSettings: async () => {},
    stopTask: async () => {},
    backgroundTask: async () => false,
    supportedModels: async () => [],
    mcpServerStatus: async () => [],
    initializationResult: async () => ({
      commands: [],
      output_style: 'default',
      available_output_styles: ['default'],
      models: [],
      account: { tokenSource: 'x' }
    }),
    getSettings: async () => ({}),
    getContextUsage: async () => ({
      categories: [],
      totalTokens: 0,
      maxTokens: 200_000,
      rawMaxTokens: 200_000,
      percentage: 0,
      model: 'claude-haiku-4-5-20251001',
      isAutoCompactEnabled: true,
      memoryFiles: [],
      mcpTools: [],
      agents: []
    }),
    renameSession: async () => {}
  }
  const adapter = new ClaudeStructuredSessionAdapter({
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: THREAD },
      cwd: '/private-fixture/workspace',
      claudeConfigDir: '/private-fixture/claude',
      providerSessionId: THREAD,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: false
    }),
    onDispatchSettledLate: (settlement) => {
      void rig?.host.settleLateDispatch(settlement).catch(() => {})
    },
    onHeldSendsChanged: ({ sessionId }) => rig?.host.publishWorkChanged(sessionId),
    openConnection: async (_launch, opened) => {
      handlers = opened ?? {}
      return connection
    }
  })
  const { heldSends } = adapter
  adapter.heldSends = (sessionId) => heldUnpublished?.() ?? heldSends(sessionId)
  rig = await createQueuedMessageTestRig({ agent: 'claude', hostDeps: { adapter } })
  const { sessions } = rig.host.collaboratorsForTests()
  await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
  return {
    rig,
    session: sessions.get(SESSION)!,
    emit: (message: Record<string, unknown>) =>
      handlers.onMessage?.({ session_id: THREAD, parent_tool_use_id: null, ...message })
  }
}

/** A window or phone reading the chat through the live read both use. */
function openWindow(host: QueuedMessageTestRig['host'], onEnd: () => void) {
  let state = EMPTY_STRUCTURED_AGENT_SESSION
  let opens = 0
  const errors: string[] = []
  const read = startStructuredAgentSessionLiveRead({
    applyEvent: (event, options) => {
      state = reduceStructuredAgentSession(state, { type: 'event', event, ...options })
    },
    applyError: (message) => errors.push(message),
    getCursor: () => state.cursor,
    onContactLost: () => {},
    onHistoryReadInvalidated: () => {},
    sessionId: SESSION,
    readCurrentRequests: async () => {
      throw new Error('unused')
    },
    subscribeRetryNow: () => () => {},
    subscribe: async (params, onEvent) => {
      const unsubscribe = await host.subscribe({
        id: `window-${++opens}`,
        sessionId: SESSION,
        snapshotCatchUp: true,
        ...(params.cursor ? { cursor: params.cursor } : {}),
        emit: (event) => onEvent(structuredClone(event)),
        end: () => {
          onEnd()
          onEvent({ type: 'end' })
        }
      })
      return { unsubscribe }
    }
  })
  return {
    read,
    errors,
    opens: () => opens,
    working: () => state.working,
    turn: () => state.latestTurn?.turn.state,
    replies: () =>
      state.items.flatMap(({ body }) =>
        body.kind === 'message' && body.role === 'assistant'
          ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
          : []
      )
  }
}

function finishTurn(emit: (message: Record<string, unknown>) => void): void {
  emit({
    type: 'assistant',
    uuid: '00000000-0000-4000-8000-0000000000a1',
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-4-5-20251001',
      content: [{ type: 'text', text: 'the reply' }]
    }
  })
  emit({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'the reply',
    uuid: '00000000-0000-4000-8000-0000000000a2'
  })
  emit({
    type: 'system',
    subtype: 'session_state_changed',
    state: 'idle',
    uuid: '00000000-0000-4000-8000-0000000000a3'
  })
}

it("shows Claude's reply and the finished turn", async () => {
  const chat = await claudeChat()
  const window = openWindow(chat.rig.host, () => {})
  await chat.rig.send('fix the build').result
  await eventually(() => expect(window.turn()).toBe('running'))
  finishTurn(chat.emit)
  await eventually(() => expect(window.replies()).toEqual(['the reply']))
  await eventually(() => expect(window.working()).toBe(false))
  expect(window.opens()).toBe(1)
  window.read.dispose()
})

it("shows Claude's reply and the finished turn after silent changes outlast every read of them", async () => {
  let changing = false
  let reads = 0
  const chat = await claudeChat(() => (changing ? new Set([`unpublished-${reads}`]) : undefined))
  const window = openWindow(chat.rig.host, () => {
    changing = false
  })
  await chat.rig.send('fix the build').result
  await eventually(() => expect(window.turn()).toBe('running'))
  const { journal } = chat.session
  const history = journal.history.bind(journal)
  journal.history = async (...args) => {
    const page = await history(...args)
    reads += 1
    return page
  }
  changing = true
  finishTurn(chat.emit)
  await eventually(() => expect(changing).toBe(false))
  await eventually(() => expect(window.replies()).toEqual(['the reply']))
  await eventually(() => expect(window.working()).toBe(false))
  expect(window.errors).toEqual([])
  window.read.dispose()
})
