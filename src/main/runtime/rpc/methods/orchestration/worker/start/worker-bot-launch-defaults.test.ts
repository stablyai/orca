import { afterEach, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { refuse } from '../../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { Bot } from '../../../../../../../shared/bot-types'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { makeTestBot } from '../../../../../../bots/bot.test-fixture'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { createWorkerReleaseFixture } from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'

const SESSION = testOrcaSessionId('4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const HOME = 'home-folder'
const NEW_WORKSPACE = 'repo::new'

type Launch = { agent: Bot['agent']; model: string; effort?: string }
type Start = {
  /** The chat's running selection, or null once its record is gone. */
  chat: Launch | null
  flags?: {
    agent?: string
    model?: string
    effort?: string
    worktree?: string
    repo?: string
    name?: string
    on?: string
  }
  callerWorkspace?: string
  chatSupported?: boolean
  /** Whether the workspace the start creates takes chats, once it exists. */
  newWorkspaceTakesChats?: boolean
  /** Whether the worker's workspace runs its agents on this computer. */
  onNativeHost?: boolean
  /** The user's own command for Claude in Settings. */
  claudeCommand?: string
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
})

/** The agent and options a real worker-start seeds its new chat with, or hands its new terminal. */
async function startFromChat(start: Start) {
  const { db, runtime } = createWorkerReleaseFixture()
  const { agent: provider, ...options } = start.chat ?? { agent: 'claude' }
  const record = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION })),
    provider,
    options
  }
  const create = vi.fn<StructuredAgentSessionHost['create']>().mockResolvedValue({
    ok: false,
    refusal: refuse(
      'agent_session_operation_invalid',
      { reason: 'requestMalformed' },
      'Test stops at chat creation.'
    )
  })
  vi.spyOn(runtime.bots, 'list').mockReturnValue([
    makeTestBot({
      folderWorkspaceId: HOME,
      agent: 'claude',
      launch: { model: 'saved-model', options: { effort: 'low' } }
    })
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the settings read by worker and chat seeding.
  vi.spyOn(runtime, 'requireStore').mockReturnValue({
    getSettings: () => ({
      nativeChatPermissionMode: 'ask',
      agentCmdOverrides: start.claudeCommand ? { claude: start.claudeCommand } : {}
    })
  } as never)
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockImplementation(async (place) =>
    start.chatSupported === false ||
    (start.newWorkspaceTakesChats === false && place === `id:${NEW_WORKSPACE}`)
      ? { supported: false, reason: 'agent' }
      : { supported: true }
  )
  vi.spyOn(runtime, 'startsOrchestrationAgentOnNativeHost').mockResolvedValue(
    start.onNativeHost ?? true
  )
  vi.spyOn(runtime, 'probeOrchestrationOpenCodeModelLaunchSupport').mockRejectedValue(
    new OrchestrationError('capability_unsupported', 'OpenCode version not verified.')
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only the repo's identity and host fields.
  vi.spyOn(runtime, 'showRepo').mockResolvedValue({ id: 'repo', path: '/repo' } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only the workspace it created.
  vi.spyOn(runtime, 'createManagedWorktree').mockResolvedValue({
    worktree: { id: NEW_WORKSPACE, displayName: 'new' }
  } as never)
  vi.spyOn(runtime, 'listTerminals').mockResolvedValue({
    terminals: [],
    totalCount: 0,
    truncated: false
  })
  vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue({
    environmentId: 'env_server',
    name: 'server',
    peerFingerprint: 'fp_server',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  })
  const callServer = vi
    .spyOn(runtime, 'callOrchestrationWorkerServer')
    .mockImplementation(async (_server, method) => {
      if (method === 'status.get') {
        return {
          runtimeId: 'rt_server',
          capabilities: [
            ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
            ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
            ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
          ]
        }
      }
      throw new Error('Test stops at the start sent to the server.')
    })
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope, agent }) => ({
      envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
      provider: agent,
      agent,
      runtimeKind: 'native',
      location: record.location,
      accountHome: record.accountHome
    })
  )
  const host = {
    create,
    captureAgentStartDestination: () => null,
    publishBackgroundTasks: () => {},
    reads: { childLaunchPermissionMode: () => undefined },
    deps: {
      adapter: {},
      store: {
        getRecord: (id: string) => (id === SESSION && start.chat ? record : null),
        getConversation: () => null,
        listConversations: () => [],
        getOperationRow: () => null
      },
      agents: {
        definition: (agent: string) => structuredAgentRuntimeMetadata(agent)?.definition ?? null
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub ends the launch at host create and supplies the reads made before it.
  setStructuredAgentSessionHost(host as never)
  try {
    const receipt = await startWorker(
      { from: ADDRESS, spec: 'Do work', ...start.flags },
      {
        runtime,
        orchestrationMutation: {
          callerFingerprint: 'caller',
          requestId: 'start-1',
          method: 'orchestration.workerStart',
          payloadHash: 'hash'
        },
        orchestrationCaller: {
          address: ADDRESS,
          terminalHandle: null,
          paneKey: null,
          orcaSessionId: SESSION,
          sessionId: SESSION,
          workspaceId: start.callerWorkspace ?? `folder:${HOME}`
        }
      }
    )
    const seeded = create.mock.lastCall?.[1]
    return {
      receipt,
      chat: seeded && {
        agent: seeded.provider,
        model: seeded.options?.model,
        effort: seeded.options?.effort
      },
      terminal: vi.mocked(runtime.createTerminal).mock.lastCall?.[1],
      sentToServer: callServer.mock.calls.find(
        ([, method]) => method === 'orchestration.federationAttachStart'
      )?.[2]
    }
  } finally {
    db.close()
  }
}

const OPUS_HIGH: Launch = { agent: 'claude', model: 'opus', effort: 'high' }

it.each<{ name: string; start: Start; expected: Partial<Launch> & { agent: string } }>([
  {
    name: "the chat's running selection over the bot's saved one",
    start: { chat: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'medium' } },
    expected: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'medium' }
  },
  {
    name: "the bot's saved launch once the chat's record is gone",
    start: { chat: null },
    expected: { agent: 'claude', model: 'saved-model', effort: 'low' }
  },
  {
    name: 'a model only a chat of its agent can take',
    start: { chat: { agent: 'cline', model: 'cline-pass/glm' } },
    expected: { agent: 'cline', model: 'cline-pass/glm' }
  },
  {
    name: "another agent's own defaults",
    start: { chat: OPUS_HIGH, flags: { agent: 'codex' } },
    expected: { agent: 'codex' }
  },
  {
    name: "a named model without the chat's effort",
    start: { chat: OPUS_HIGH, flags: { model: 'sonnet' } },
    expected: { agent: 'claude', model: 'sonnet' }
  },
  {
    name: "the chat's effort when the start names the chat's model",
    start: { chat: OPUS_HIGH, flags: { agent: 'claude', model: 'opus' } },
    expected: OPUS_HIGH
  },
  {
    name: "a named effort on the chat's model",
    start: { chat: OPUS_HIGH, flags: { effort: 'low' } },
    expected: { agent: 'claude', model: 'opus', effort: 'low' }
  }
])("starts a bot's worker on $name", async ({ start, expected }) => {
  const { chat } = await startFromChat(start)
  expect(chat).toEqual({ model: undefined, effort: undefined, ...expected })
})

it('starts a terminal without a model it cannot take, and says so', async () => {
  const { receipt, terminal } = await startFromChat({
    chat: { agent: 'cline', model: 'cline-pass/glm' },
    chatSupported: false
  })
  expect(terminal).toMatchObject({ startupAgent: 'cline' })
  expect(terminal).not.toHaveProperty('launchPreferences')
  expect(receipt).toMatchObject({
    warning: expect.stringContaining('not carrying over model cline-pass/glm: ')
  })
})

it("runs the user's own command as it is when it already names a model", async () => {
  const { receipt, terminal } = await startFromChat({
    chat: OPUS_HIGH,
    chatSupported: false,
    claudeCommand: 'claude --model sonnet'
  })
  expect(terminal).toMatchObject({ startupAgent: 'claude' })
  expect(terminal).not.toHaveProperty('launchPreferences')
  expect(receipt).toMatchObject({
    warning: expect.stringContaining('not carrying over model opus / effort high: ')
  })
})

it("adds no effort to a named model when the user's own command sets one", async () => {
  const { terminal } = await startFromChat({
    chat: OPUS_HIGH,
    flags: { model: 'opus' },
    chatSupported: false,
    claudeCommand: 'claude --effort low'
  })
  expect(terminal).toMatchObject({ launchPreferences: { model: 'opus' } })
  expect(terminal?.launchPreferences?.effort).toBeUndefined()
})

it('sends a workspace on another host only a model Orca lists', async () => {
  const unlisted = await startFromChat({
    chat: { agent: 'claude', model: 'my-gateway-model', effort: 'high' },
    chatSupported: false,
    onNativeHost: false
  })
  expect(unlisted.terminal).toMatchObject({ startupAgent: 'claude' })
  expect(unlisted.terminal).not.toHaveProperty('launchPreferences')

  const listed = await startFromChat({
    chat: OPUS_HIGH,
    chatSupported: false,
    onNativeHost: false
  })
  expect(listed.terminal).toMatchObject({ launchPreferences: { model: 'opus', effort: 'high' } })
})

it('leaves a worker started outside a bot home on its own defaults', async () => {
  const { terminal } = await startFromChat({
    chat: OPUS_HIGH,
    flags: { agent: 'claude' },
    callerWorkspace: 'repo::worktree'
  })
  expect(terminal).toMatchObject({ startupAgent: 'claude' })
  expect(terminal).not.toHaveProperty('launchPreferences')
})

const IN_NEW_WORKSPACE = { worktree: 'new-child', repo: 'id:repo', name: 'new' }

it.each([
  { place: 'a new workspace', flags: IN_NEW_WORKSPACE },
  { place: 'a workspace whose OpenCode CLI is not verified for terminals', flags: {} }
])("starts an OpenCode chat on the chat's model in $place", async ({ flags }) => {
  const { chat, receipt } = await startFromChat({
    chat: { agent: 'opencode', model: 'anthropic/claude-opus' },
    flags
  })
  expect(chat).toEqual({ agent: 'opencode', model: 'anthropic/claude-opus', effort: undefined })
  expect(receipt).not.toHaveProperty('warning')
})

it('starts a terminal without the model when the new workspace turns out to refuse chats', async () => {
  const { receipt, chat, terminal } = await startFromChat({
    chat: { agent: 'dsh', model: 'deepseek-v4' },
    flags: IN_NEW_WORKSPACE,
    newWorkspaceTakesChats: false
  })
  expect(chat).toBeUndefined()
  expect(terminal).toMatchObject({ startupAgent: 'dsh' })
  expect(terminal).not.toHaveProperty('launchPreferences')
  expect(receipt).toMatchObject({
    warning: expect.stringContaining('not carrying over model deepseek-v4: ')
  })
})

it.each([
  { chat: OPUS_HIGH, sent: OPUS_HIGH },
  {
    chat: { agent: 'claude', model: 'my-gateway-model', effort: 'high' },
    sent: { agent: 'claude' }
  },
  {
    chat: { agent: 'claude', model: 'haiku', effort: 'high' },
    model: 'haiku',
    sent: { agent: 'claude', model: 'haiku' }
  }
] satisfies { chat: Launch; model?: string; sent: Partial<Launch> }[])(
  'sends a paired server $sent for a chat on $chat.model',
  async ({ chat, model, sent }) => {
    const { sentToServer } = await startFromChat({
      chat,
      flags: { on: 'server', worktree: 'id:repo::remote', model }
    })
    expect(sentToServer).toMatchObject({ model: undefined, effort: undefined, ...sent })
  }
)
