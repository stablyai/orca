import * as client from '../../../telemetry/client'
import { chatStart } from '../../../telemetry/existing-session-start'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { expect, it, vi } from 'vitest'
import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import { claudeUnwrittenUserMessageError } from '../../sdk-transport/claude-agent-sdk-user-message-queue'
import { ClaudeStructuredSessionAdapter } from '../claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../launch/claude-structured-launch-resolution'

const SESSION = '00000000-0000-4000-8000-00000000c1a3'

/** A connection whose input can break while its agent (run by the terminal daemon) keeps running; a
 *  close proves the agent ended unless the next one is left unproven. */
function faultedConnection(account = {}) {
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
      account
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

async function openChat(account = {}) {
  const agent = faultedConnection(account)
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
  const acquired = await adapter.acquire({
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
  return { agent, adapter, send, acquired }
}

it('a faulted agent whose close is unproven is not replaced, so no second agent joins it', async () => {
  const { agent, send } = await openChat()
  agent.breakInput()
  agent.leaveNextCloseUnproven()

  await expect(send('client-1')).resolves.toMatchObject({
    state: 'rejected',
    rejection: { kind: 'writeFailed' }
  })
})

it('refuses a live batch before arming Claude when its turn has ended', async () => {
  const { agent, adapter } = await openChat()
  agent.connection.send = async (_message, authorize) => {
    await authorize?.()
  }
  await expect(
    adapter.dispatch({
      sessionId: 'chat-1',
      fence: 1,
      clientMessageId: 'batch',
      liveTurnId: 'ended',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'batch' }] }
    })
  ).rejects.toMatchObject({
    outcome: { state: 'rejected', rejection: { neverReachedAgent: true } }
  })
})

it('measures the started agent by user and organization even with identical saved emails', async () => {
  const settings = getDefaultSettings('/test')
  settings.claudeManagedAccounts = ['a', 'b'].map((id) => ({
    id,
    email: 'same@example.test',
    claudeUser: { id, organizationUuid: 'org' },
    managedAuthPath: `/${id}`,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    authMethod: 'subscription-oauth'
  }))
  const store = vi
    .spyOn(client, 'sessionStartStore')
    .mockReturnValue({ getSettings: () => settings, updateSettings: () => settings })
  const consent = vi.spyOn(client, 'isTelemetryEnabled').mockReturnValue(true)
  const observation = chatStart(
    agentSessionRecordFixture({
      sessionId: 'chat-1',
      providerHandleChain: [
        {
          linkId: 'old',
          handle: claudeProviderHandle(SESSION, null),
          origin: 'created',
          mintedAtFence: 1,
          observedAt: 1
        }
      ]
    })
  )
  try {
    const { adapter, acquired } = await openChat({
      accountUuid: 'b',
      organizationUuid: 'org',
      email: 'same@example.test'
    })
    await adapter.open({
      sessionId: 'chat-1',
      fence: 1,
      acquisitionGeneration: acquired.acquisitionGeneration,
      signal: new AbortController().signal
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(observation?.actual).toBe('b')
  } finally {
    observation?.finish()
    store.mockRestore()
    consent.mockRestore()
  }
})
