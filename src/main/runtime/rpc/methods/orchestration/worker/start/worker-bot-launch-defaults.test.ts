import { afterEach, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { refuse } from '#shared/agent-session/failures/agent-session-wire-refusals'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { Bot } from '#shared/bot-types'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { makeTestBot } from '../../../../../../bots/core/bot.test-fixture'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { createWorkerReleaseFixture } from '../release/worker-release.test-fixture'
import { AGENT_LAUNCH_AGENT_COPY_RUNTIME_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { FederationAttachStartParams } from '#shared/rpc-contract/orchestration/orchestration-federation-start-params'
import { prepareFederationAttachmentWorkerStart } from './launch/worker-start-validation'
import { startWorker } from '../worker-start-method'

const SESSION = testOrcaSessionId('4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const HOME = 'home-folder'
const NEW_WORKSPACE = 'repo::new'

type Launch = { agent: Bot['agent']; model: string; effort?: string }
type Start = {
  /** The chat's running selection, or null once its record is gone. */
  chat: Launch | null
  agentCopy?: string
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
  /** Whether the worker's workspace runs its agents on this computer, or why that is unknown. */
  onNativeHost?: boolean | Error
  /** The user's own command for Claude in Settings. */
  claudeCommand?: string
  copyCommand?: string
  oldServer?: boolean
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
    agentCopy: start.agentCopy,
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
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([
    makeTestBot({
      folderWorkspaceId: HOME,
      agentCopy: start.agentCopy,
      agent: 'claude',
      launch: { model: 'saved-model', options: { effort: 'low' } }
    })
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the settings read by worker and chat seeding.
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
    getSettings: () => ({
      nativeChatPermissionMode: 'ask',
      agentCopies: [
        { id: 'claude.work', agent: 'claude', name: 'Work', chat: true, command: start.copyCommand }
      ],
      agentCmdOverrides: start.claudeCommand ? { claude: start.claudeCommand } : {}
    })
  } as never)
  vi.spyOn(runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport').mockImplementation(
    async (place) =>
      start.chatSupported === false ||
      (start.newWorkspaceTakesChats === false && place === `id:${NEW_WORKSPACE}`)
        ? { supported: false, reason: 'agent' }
        : { supported: true }
  )
  const { onNativeHost = true } = start
  const hostLookup = vi
    .spyOn(runtime.parts.workers, 'startsOrchestrationAgentOnNativeHost')
    .mockImplementation(async () => {
      if (onNativeHost instanceof Error) {
        throw onNativeHost
      }
      return onNativeHost
    })
  vi.spyOn(runtime.parts.workers, 'probeOrchestrationOpenCodeModelLaunchSupport').mockRejectedValue(
    new OrchestrationError('capability_unsupported', 'OpenCode version not verified.')
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only the repo's identity and host fields.
  vi.spyOn(runtime, 'showRepo').mockResolvedValue({ id: 'repo', path: '/repo' } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only the workspace it created.
  vi.spyOn(runtime.parts.workspaceCreation, 'createManagedWorktree').mockResolvedValue({
    worktree: { id: NEW_WORKSPACE, displayName: 'new' }
  } as never)
  vi.spyOn(runtime.parts.queries, 'listTerminals').mockResolvedValue({
    terminals: [],
    totalCount: 0,
    truncated: false
  })
  vi.spyOn(runtime.parts.orchestration, 'resolveOrchestrationWorkerServer').mockResolvedValue({
    environmentId: 'env_server',
    name: 'server',
    peerFingerprint: 'fp_server',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  })
  const callServer = vi
    .spyOn(runtime.parts.orchestration, 'callOrchestrationWorkerServer')
    .mockImplementation(async (_server, method) => {
      if (method === 'status.get') {
        return {
          runtimeId: 'rt_server',
          capabilities: [
            ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
            ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
            ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY,
            ...(start.oldServer ? [] : [AGENT_LAUNCH_AGENT_COPY_RUNTIME_CAPABILITY])
          ]
        }
      }
      throw new Error('Test stops at the start sent to the server.')
    })
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime.parts.chatHost, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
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
      hostLookup,
      chat: seeded && {
        agent: seeded.provider,
        agentCopy: seeded.agentCopy,
        model: seeded.options?.model,
        effort: seeded.options?.effort
      },
      terminal: vi.mocked(runtime.parts.launches.createTerminal).mock.lastCall?.[1],
      sentToServer: callServer.mock.calls.find(
        ([, method]) => method === 'orchestration.federationAttachStart'
      )?.[2]
    }
  } finally {
    db.close()
  }
}

const IN_NEW_WORKSPACE = { worktree: 'new-child', repo: 'id:repo', name: 'new' }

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

it("leaves the chat's model and effort off a workspace on another host", async () => {
  const inherited = await startFromChat({
    chat: OPUS_HIGH,
    chatSupported: false,
    onNativeHost: false
  })
  expect(inherited.terminal).toMatchObject({ startupAgent: 'claude' })
  expect(inherited.terminal).not.toHaveProperty('launchPreferences')

  const named = await startFromChat({
    chat: OPUS_HIGH,
    flags: { model: 'opus' },
    chatSupported: false,
    onNativeHost: false
  })
  expect(named.terminal).toMatchObject({ launchPreferences: { model: 'opus' } })
  expect(named.terminal?.launchPreferences?.effort).toBeUndefined()
})

it("keeps the chat's model and effort on a chat, wherever a terminal there would run", async () => {
  const { chat, hostLookup } = await startFromChat({ chat: OPUS_HIGH, onNativeHost: false })
  expect(chat).toEqual(OPUS_HIGH)
  expect(hostLookup).not.toHaveBeenCalled()
})

it("starts a terminal without the chat's choices when its host cannot be resolved", async () => {
  const { terminal } = await startFromChat({
    chat: OPUS_HIGH,
    chatSupported: false,
    onNativeHost: new Error('project_runtime_repair_required')
  })
  expect(terminal).toMatchObject({ startupAgent: 'claude' })
  expect(terminal).not.toHaveProperty('launchPreferences')
})

it("leaves the chat's choices off the terminal a refused chat falls back to on another host", async () => {
  const { chat, terminal } = await startFromChat({
    chat: OPUS_HIGH,
    flags: IN_NEW_WORKSPACE,
    newWorkspaceTakesChats: false,
    onNativeHost: false
  })
  expect(chat).toBeUndefined()
  expect(terminal).toMatchObject({ startupAgent: 'claude' })
  expect(terminal).not.toHaveProperty('launchPreferences')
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

it("sends a paired server the chat's agent and leaves the model and effort to that server", async () => {
  const { sentToServer } = await startFromChat({
    chat: OPUS_HIGH,
    flags: { on: 'server', worktree: 'id:repo::remote' }
  })
  expect(sentToServer).toMatchObject({ agent: 'claude', model: undefined, effort: undefined })
})

it('starts workers as the bot chat copy unless a different agent is selected', async () => {
  const agentCopy = 'claude.work'
  const active = await startFromChat({ chat: OPUS_HIGH, agentCopy })
  expect(active.chat).toEqual({ ...OPUS_HIGH, agentCopy })
  const saved = await startFromChat({ chat: null, agentCopy, chatSupported: false })
  expect(saved.terminal?.launchPreferences).toMatchObject({ agentCopy, model: 'saved-model' })
  const base = await startFromChat({ chat: OPUS_HIGH, agentCopy, flags: { agent: 'claude' } })
  expect(base.chat).toEqual({
    agent: 'claude',
    agentCopy: undefined,
    model: undefined,
    effort: undefined
  })
  const switched = await startFromChat({
    chat: { agent: 'codex', model: 'gpt-6.2-sol' },
    agentCopy
  })
  expect(switched.chat).toMatchObject({ agent: 'codex', agentCopy: undefined })
  const paired = await startFromChat({
    chat: OPUS_HIGH,
    agentCopy,
    flags: { on: 'server', worktree: 'id:repo::remote' }
  })
  expect(paired.sentToServer).toMatchObject({
    agent: agentCopy,
    model: undefined,
    effort: undefined
  })
})

it('keeps the copy when a terminal on another host cannot take the inherited choices', async () => {
  const agentCopy = 'claude.work'
  const start = { chat: OPUS_HIGH, agentCopy, chatSupported: false, onNativeHost: false }
  const inherited = await startFromChat(start)
  expect(inherited.terminal?.launchPreferences).toEqual({ agentCopy })
  const named = await startFromChat({ ...start, flags: { model: 'opus' } })
  expect(named.terminal?.launchPreferences).toEqual({ agentCopy, model: 'opus' })
})

it('checks the copy command for conflicts before inheriting a bot chat model or effort', async () => {
  const agentCopy = 'claude.work'
  const start = { chat: OPUS_HIGH, agentCopy, chatSupported: false }
  const own = await startFromChat({ ...start, copyCommand: 'claude --model sonnet' })
  expect(own.terminal?.launchPreferences).toEqual({ agentCopy })
  expect(own.receipt).toMatchObject({
    warning: expect.stringContaining('not carrying over model opus')
  })
  const base = await startFromChat({ ...start, claudeCommand: 'claude --model sonnet' })
  expect(base.terminal?.launchPreferences).toEqual({ agentCopy, model: 'opus', effort: 'high' })
  const named = await startFromChat({
    ...start,
    flags: { model: 'opus' },
    copyCommand: 'claude --effort low'
  })
  expect(named.terminal?.launchPreferences).toEqual({ agentCopy, model: 'opus' })
})

it('keeps model and effort only on the same copy for chat and terminal workers', async () => {
  const agentCopy = 'claude.work'
  const start = { chat: OPUS_HIGH, agentCopy, chatSupported: false }
  const terminal = await startFromChat({ ...start, flags: { agent: agentCopy } })
  expect(terminal.terminal?.launchPreferences).toEqual({ agentCopy, model: 'opus', effort: 'high' })
  const base = await startFromChat({ ...start, flags: { agent: 'claude' } })
  expect(base.terminal?.startupAgent).toBe('claude')
  expect(base.terminal?.launchPreferences).toBeUndefined()
  const saved = await startFromChat({ chat: null, agentCopy })
  expect(saved.chat).toEqual({ agent: 'claude', agentCopy, model: 'saved-model', effort: 'low' })
})

it('refuses a bot copy on a paired server without copy support', async () => {
  await expect(
    startFromChat({
      chat: OPUS_HIGH,
      agentCopy: 'claude.work',
      oldServer: true,
      flags: { on: 'server', worktree: 'id:repo::remote' }
    })
  ).rejects.toMatchObject({
    code: 'capability_unsupported',
    message: expect.stringContaining('claude.work')
  })
})

it('refuses an inherited copy missing from the paired server', async () => {
  const paired = await startFromChat({
    chat: OPUS_HIGH,
    agentCopy: 'claude.work',
    flags: { on: 'server', worktree: 'id:repo::remote' }
  })
  const { db, runtime } = createWorkerReleaseFixture()
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a missing copy stops validation at settings lookup.
    vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
      getSettings: () => ({ agentCopies: [] })
    } as never)
    await expect(
      prepareFederationAttachmentWorkerStart({
        params: FederationAttachStartParams.parse(paired.sentToServer),
        runtime,
        createsWorktree: false
      })
    ).rejects.toMatchObject({
      code: 'agent_unconfigured',
      message: 'Unknown agent copy "claude.work".'
    })
  } finally {
    db.close()
  }
})
