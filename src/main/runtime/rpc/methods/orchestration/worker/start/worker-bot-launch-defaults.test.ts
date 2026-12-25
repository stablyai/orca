import { afterEach, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { refuse } from '../../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { Bot } from '../../../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../../bots/bot.test-fixture'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import { createWorkerReleaseFixture } from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'

const SESSION = testOrcaSessionId('4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const HOME = 'home-folder'

type Launch = { agent: Bot['agent']; model: string; effort?: string }
type Start = {
  /** The chat's running selection, or null once its record is gone. */
  chat: Launch | null
  flags?: { agent?: string; model?: string; effort?: string }
  callerWorkspace?: string
  chatSupported?: boolean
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
    getSettings: () => ({ nativeChatPermissionMode: 'ask' })
  } as never)
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue(
    start.chatSupported === false ? { supported: false, reason: 'agent' } : { supported: true }
  )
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
      terminal: vi.mocked(runtime.createTerminal).mock.lastCall?.[1]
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

it('leaves a worker started outside a bot home on its own defaults', async () => {
  const { terminal } = await startFromChat({
    chat: OPUS_HIGH,
    flags: { agent: 'claude' },
    callerWorkspace: 'repo::worktree'
  })
  expect(terminal).toMatchObject({ startupAgent: 'claude' })
  expect(terminal).not.toHaveProperty('launchPreferences')
})
