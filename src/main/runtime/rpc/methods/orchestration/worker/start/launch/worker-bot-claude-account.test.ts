import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { refuse } from '../../../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { formatOrcaSessionAddress } from '../../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '../../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  claudeAccountPinFor,
  installClaudeAccountPins
} from '../../../../../../../claude-accounts/profiles/routing/claude-account-pins'
import { installClaudeProfileRouter } from '../../../../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { StructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../../../../../agent-session/installation/structured-agent-runtime-metadata'
import type { OrchestrationSessionCaller } from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import '../../../../../../orchestration/db/contract-constants'
import '../../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../../orchestration/db/attempt-outcome-projection'
import { launchClaudeAccountOf } from '../../../../../../orchestration/db/launch-accounts/launch-claude-account-lookup'
import {
  createWorkerReleaseFixture,
  isStartReceipt
} from '../../release/worker-release.test-fixture'
import { startWorker } from '../../worker-start-method'

const BOT_CHAT = testOrcaSessionId('4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37')
const WORKER_CHAT = testOrcaSessionId('8c673b73-db35-4202-a1b7-9d9dacfd17fb')
const BOT_HOME = 'folder:bot-home'
const PROJECT = 'repo::worktree'
const UNAVAILABLE = {
  message: expect.stringContaining('which is signed out or was removed'),
  data: { effectsApplied: false, reason: 'claudeBotAccountUnavailable' }
}

let fixture: ReturnType<typeof createWorkerReleaseFixture>
let bot: { id: string; folderWorkspaceId: string; claudeAccountId?: string }
/** Saved Claude accounts, and whether each is signed in. The computer selects neither of them. */
let accounts: Map<string, 'signedIn' | 'signedOut'>
/** Each worker chat created, with the account it was bound to as its create began. */
let created: { sessionId: string; account: string | null }[]

function chatIn(sessionId: string, workspaceId: string) {
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
  return { ...record, location: { ...record.location, workspaceId } }
}

function callerIn(
  sessionId: typeof BOT_CHAT,
  workspaceId: string,
  handle: string | null = null
): OrchestrationSessionCaller {
  return {
    address: handle ?? formatOrcaSessionAddress(sessionId),
    terminalHandle: handle,
    paneKey: null,
    orcaSessionId: sessionId,
    sessionId,
    workspaceId
  }
}

function start(
  params: { agent?: string; account?: string } = {},
  caller = callerIn(BOT_CHAT, BOT_HOME)
) {
  return startWorker(
    {
      from: caller.address,
      spec: 'Do work',
      agent: 'claude',
      worktree: `id:${PROJECT}`,
      ...params
    },
    { runtime: fixture.runtime, orchestrationCaller: caller }
  )
}

beforeEach(() => {
  fixture = createWorkerReleaseFixture()
  const { db, runtime } = fixture
  bot = { id: 'bot-a', folderWorkspaceId: 'bot-home', claudeAccountId: 'account-a' }
  accounts = new Map([
    ['account-a', 'signedIn'],
    ['account-c', 'signedIn']
  ])
  created = []
  const records = new Map<string, ReturnType<typeof chatIn>>([
    [BOT_CHAT, chatIn(BOT_CHAT, BOT_HOME)]
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start reads only a bot's id, home and account.
  vi.spyOn(runtime.bots, 'list').mockImplementation(() => [bot] as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the settings read by worker and chat seeding.
  vi.spyOn(runtime, 'requireStore').mockReturnValue({
    getSettings: () => ({ nativeChatProviders: { claude: true, codex: true } })
  } as never)
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({ supported: true })
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope, agent: provider }) => {
      const { location, accountHome } = chatIn(BOT_CHAT, PROJECT)
      return {
        envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
        provider,
        agent: provider,
        runtimeKind: 'native',
        location,
        accountHome,
        options: {}
      }
    }
  )
  const host = {
    create: async (_caller: unknown, { envelope }: { envelope: { sessionId: string } }) => {
      const { sessionId } = envelope
      created.push({ sessionId, account: launchClaudeAccountOf(db, sessionId) })
      // The chat's record is reserved, as an eager start leaves it, so the worker exists from here.
      records.set(sessionId, chatIn(sessionId, PROJECT))
      return {
        ok: false,
        refusal: refuse(
          'agent_session_operation_invalid',
          { reason: 'requestMalformed' },
          'Test stops at chat creation.'
        )
      }
    },
    captureAgentStartDestination: () => null,
    publishBackgroundTasks: () => {},
    reads: { childLaunchPermissionMode: () => undefined },
    deps: {
      adapter: {
        runningPermissionMode: () => undefined,
        permissionModeRequiresAcquisition: () => false
      },
      store: {
        getRecord: (id: string) => records.get(id) ?? null,
        getConversation: (id: string) => {
          const record = records.get(id)
          return record ? agentSessionConversationView(record) : null
        },
        listConversations: () => [...records.values()].map(agentSessionConversationView),
        selectWritableRecord: (id: string) =>
          records.has(id) ? { kind: 'writable' } : { kind: 'missing' },
        getOperationRow: () => null
      },
      agents: {
        definition: (provider: string) =>
          structuredAgentRuntimeMetadata(provider)?.definition ?? null
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub ends the launch at host create and supplies the reads made before it.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  const router = {
    envReady: Promise.resolve(),
    savedAccount: (id: string) => (accounts.has(id) ? { id } : undefined),
    accountLogin: (id: string) => (accounts.get(id) === 'signedIn' ? { id } : null),
    coveredBySystemDefault: () => false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start asks the router only whether an account is saved and signed in.
  installClaudeProfileRouter(router as never)
  installClaudeAccountPins({
    bot: (workspaceId) => (workspaceId === BOT_HOME ? (bot.claudeAccountId ?? null) : null),
    launch: (sessionId) => launchClaudeAccountOf(db, sessionId)
  })
})

afterEach(() => {
  installClaudeAccountPins(undefined)
  installClaudeProfileRouter(undefined)
  setStructuredAgentSessionHost(null)
  fixture.db.close()
  vi.restoreAllMocks()
})

it("starts a pinned bot's Claude worker on the bot's account, and keeps it there when the pin changes", async () => {
  await start()
  expect(created).toEqual([{ sessionId: expect.any(String), account: 'account-a' }])

  const worker = created[0]!.sessionId
  const place = { workspaceId: PROJECT, wslDistro: null }
  bot.claudeAccountId = 'account-c'
  expect(claudeAccountPinFor(place, worker)).toBe('account-a')
  delete bot.claudeAccountId
  expect(claudeAccountPinFor(place, worker)).toBe('account-a')
})

it('starts the worker on --account ahead of the pin, even when the pinned account is gone', async () => {
  accounts.delete('account-a')
  await start({ account: 'account-c' })
  expect(created.map(({ account }) => account)).toEqual(['account-c'])
})

it('binds no account for an unpinned bot, another agent, or a caller that is not the bot', async () => {
  await start({ agent: 'codex' })
  await start({}, callerIn(WORKER_CHAT, PROJECT))
  delete bot.claudeAccountId
  await start()
  expect(created.map(({ account }) => account)).toEqual([null, null, null])
})

it.each([
  ['removed', () => accounts.delete('account-a')],
  ['signed out', () => accounts.set('account-a', 'signedOut')]
])('refuses the start before any Dispatch when the pinned account is %s', async (_state, lose) => {
  lose()
  await expect(start()).rejects.toMatchObject(UNAVAILABLE)
  expect(created).toEqual([])
  expect(fixture.db.db.prepare('SELECT count(*) AS n FROM dispatch_contexts').get()).toEqual({
    n: 0
  })
})

it('refuses the start on a host that manages no Claude accounts, which would ignore the pin', async () => {
  installClaudeProfileRouter(undefined)
  await expect(start()).rejects.toMatchObject({ code: 'capability_unsupported' })
  expect(created).toEqual([])
})

it("leaves a pinned bot's worker that starts as a terminal alone, whatever the pin's state", async () => {
  accounts.delete('account-a')
  vi.mocked(fixture.runtime.getStructuredAgentSessionCreateSupport).mockResolvedValue({
    supported: false,
    reason: 'agent'
  })
  await expect(start()).resolves.toMatchObject({ mode: { mode: 'terminal' }, state: 'ready' })
  expect(created).toEqual([])
})

it("checks the bot's account when a terminal follow-up cannot resume and starts a fresh chat", async () => {
  const caller = callerIn(BOT_CHAT, BOT_HOME)
  const first = await start()
  if (!isStartReceipt(first) || !('runId' in first) || typeof first.runId !== 'string') {
    throw new Error('Missing the first worker Dispatch')
  }
  const { dispatchId, runId } = first
  const followUp = () =>
    startWorker(
      { from: caller.address, run: runId, spec: 'Continue' },
      { runtime: fixture.runtime, orchestrationCaller: caller },
      {
        of: dispatchId,
        addressed: dispatchId,
        place: async () => ({
          delivery: 'reopened',
          worktreeId: PROJECT,
          agent: 'claude',
          reopensTerminal: true,
          reopen: async () => null
        })
      }
    )
  accounts.delete('account-a')
  await expect(followUp()).resolves.toMatchObject({
    state: 'failed',
    lastError: expect.stringContaining('which is signed out or was removed')
  })
  expect(created).toHaveLength(1)
})

it("starts a bot worker's own helper on the bot's account", async () => {
  const { db, runtime, activeRunId } = fixture
  const handle = 'worker_bot_a'
  const { dispatch } = db.createStartingWorkerDispatch({
    taskSpec: "The bot's work",
    taskRunId: activeRunId,
    creator: { kind: 'session', orcaSessionId: BOT_CHAT },
    maxDepth: 3,
    startOptions: { agent: 'claude' },
    runtimeEpoch: runtime.getRuntimeId()
  })
  db.db
    .prepare('UPDATE dispatch_contexts SET assignee_handle = ? WHERE id = ?')
    .run(handle, dispatch.id)
  await start({}, callerIn(WORKER_CHAT, PROJECT, handle))
  expect(created.map(({ account }) => account)).toEqual(['account-a'])
})
