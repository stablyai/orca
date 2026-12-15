import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { expect, it } from 'vitest'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import {
  claudeUnwrittenUserMessageError,
  createClaudeUserMessageQueue
} from '../../sdk-transport/claude-agent-sdk-user-message-queue'
import { ClaudeStructuredSessionAdapter } from '../claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../launch/claude-structured-launch-resolution'

const SESSION = '00000000-0000-4000-8000-00000000c1a3'

/** A connection whose input can break while its agent (run by the terminal daemon) keeps running; a
 *  close proves the agent ended unless the next one is left unproven. */
function faultedConnection() {
  const fault = new Error('Request timed out: relayWrite')
  let faulted = false
  let closing = false
  let rootExited = false
  let nextCloseUnproven = false
  const connection: ClaudeStreamJsonConnection = {
    pid: 4244,
    spawned: Promise.resolve(),
    get closed() {
      return faulted || closing || rootExited
    },
    get faulted() {
      return faulted && !closing && !rootExited
    },
    get exitVerdict() {
      const root = rootExited ? 'exited' : 'live'
      return { root, tree: root } as const
    },
    send: async () => {
      if (faulted || closing) {
        throw claudeUnwrittenUserMessageError(fault)
      }
    },
    close: async () => {
      closing = true
      rootExited = !nextCloseUnproven
      nextCloseUnproven = false
      return rootExited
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
      account: {}
    }),
    getSettings: async () => ({}),
    getContextUsage: async () => ({
      categories: [],
      totalTokens: 0,
      maxTokens: 200_000,
      rawMaxTokens: 200_000,
      percentage: 0,
      model: 'claude-sonnet-4-6',
      isAutoCompactEnabled: true,
      memoryFiles: [],
      mcpTools: [],
      agents: []
    }),
    renameSession: async () => {}
  }
  return {
    connection,
    breakInput: () => {
      faulted = true
    },
    leaveNextCloseUnproven: () => {
      nextCloseUnproven = true
    }
  }
}

async function openChat() {
  const agent = faultedConnection()
  const adapter = new ClaudeStructuredSessionAdapter({
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: SESSION },
      cwd: '/tmp/claude-faulted-agent',
      claudeConfigDir: '/tmp/claude-faulted-agent-config',
      providerSessionId: SESSION,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: false
    }),
    openConnection: async () => agent.connection
  })
  await adapter.acquire({
    identity: {
      sessionId: 'chat-1',
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'claude',
      providerHandle: null
    },
    fence: 1,
    spawnToken: 'spawn-1',
    events: { appendItem: () => {}, appendTombstone: () => {}, publish: () => {} }
  })
  const send = (clientMessageId: string) =>
    adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'still there?' }] },
      fence: 1
    })
  return { agent, adapter, send }
}

it('a chat whose input broke while its agent runs on gets a new agent once the old one is proven ended', async () => {
  const { agent, send } = await openChat()
  agent.breakInput()

  const replaced = send('client-1')
  await expect(replaced).rejects.toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
  await expect(replaced).rejects.toMatchObject({ reason: 'replaced' })
})

it('a faulted agent whose close is unproven is not replaced, so no second agent joins it', async () => {
  const { agent, send } = await openChat()
  agent.breakInput()
  agent.leaveNextCloseUnproven()

  await expect(send('client-1')).resolves.toMatchObject({
    state: 'rejected',
    rejection: { kind: 'writeFailed' }
  })
})

it('a closing connection is not replaced, even after its input broke', async () => {
  const { agent, adapter, send } = await openChat()
  agent.breakInput()
  agent.leaveNextCloseUnproven()
  await adapter.closeSession('chat-1').catch(() => false)

  await expect(send('client-1')).resolves.toMatchObject({
    state: 'rejected',
    rejection: { kind: 'writeFailed' }
  })
})

function queuedFrame(text: string): SDKUserMessage {
  return {
    type: 'user',
    message: { role: 'user', content: text },
    parent_tool_use_id: null,
    session_id: SESSION
  }
}

it.each(['direct', 'kept', 'replacement'])(
  'Stop preserves the ordered queue during %s handover',
  async (path) => {
    const rig = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    const { agent, adapter } = await openChat()
    const inbox = createClaudeUserMessageQueue()
    const entered = Promise.withResolvers<void>()
    const frames = inbox.messages[Symbol.asyncIterator]()
    const first = inbox.push(queuedFrame('active')).catch(() => {})
    await frames.next()
    let release = () => {}
    try {
      const active = await rig.workingSend()
      const ids: string[] = []
      for (const text of path === 'direct' ? ['one'] : ['one', 'two']) {
        const result = await rig.send(text, 'queue-if-active').result
        if (!result.ok || !('queued' in result.value)) {
          throw new Error('expected queue')
        }
        ids.push(result.value.queued.messageId)
      }
      if (path === 'replacement') {
        release = rig.holdNextStart()
        rig.dispatch.mockImplementationOnce(async () => {
          throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
        })
      } else {
        if (path === 'kept') {
          Object.assign(agent.connection, { kept: {} })
        }
        agent.connection.send = (message, before, signal) => {
          const result = inbox.push(queuedFrame(String(message.uuid)), before, signal)
          entered.resolve()
          return result
        }
        rig.dispatch.mockImplementationOnce((input) => {
          input.signal?.addEventListener('abort', () => inbox.fail(new Error('closed')))
          return adapter.dispatch({ ...input, sessionId: 'chat-1' })
        })
      }
      await rig.settleAccepted(active, 'active')
      await (path === 'replacement'
        ? eventually(() => expect(rig.starts.mock.calls.length).toBe(2))
        : entered.promise)
      const stopped = rig.stop()
      release()
      expect(await stopped).toMatchObject({ ok: true })
      await eventually(async () =>
        expect(await rig.drafts()).toMatchObject(
          ids.map((messageId) => ({ messageId, state: 'waiting' }))
        )
      )
      expect(await rig.queuePause()).toEqual({ reason: 'stopped' })
    } finally {
      release()
      inbox.fail(new Error('done'))
      await first
      await rig.dispose()
    }
  }
)

it('a kept relay fault allows replacement but an intentional close does not', async () => {
  const { agent, send } = await openChat()
  Object.assign(agent.connection, { kept: {} })
  agent.breakInput()
  await expect(send('first')).rejects.toMatchObject({ reason: 'replaced' })
  await expect(send('second')).resolves.toMatchObject({
    state: 'rejected',
    rejection: { kind: 'writeFailed' }
  })
})

it('Stop withdraws the next frame while the handed-off frame remains uncertain', async () => {
  const { adapter, agent } = await openChat()
  const inbox = createClaudeUserMessageQueue()
  const stop = new AbortController()
  const frames = inbox.messages[Symbol.asyncIterator]()
  const queued = Promise.withResolvers<void>()
  agent.connection.send = (message, before, signal) => {
    const pushed = inbox.push(queuedFrame(String(message.uuid)), before, signal)
    if (waiting) {
      queued.resolve()
    }
    return pushed
  }
  let waiting = false
  const dispatch = (id: string) =>
    adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: id,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: id }] },
      fence: 1,
      signal: stop.signal
    })
  const first = dispatch('first')
  await frames.next()
  waiting = true
  const next = dispatch('next')
  await queued.promise
  stop.abort()
  await expect(next).rejects.toBe(stop.signal.reason)
  inbox.fail(new Error('closed'))
  await expect(first).resolves.toMatchObject({ state: 'unknown' })
})
