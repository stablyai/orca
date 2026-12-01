// Two bots on two saved Codex accounts, launched through the production account resolution and
// launch composition into a fake app-server that reports the home and account it actually got.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Store } from '../persistence/loading-store/store'
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { createSettings } from '../codex-accounts/runtime-home/runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../codex-accounts/runtime-home/runtime-home-service-test-harness'

vi.mock('electron', () => ({ app: { getPath: () => testState.userDataDir } }))
beforeEach(() => installFakeAppEnvironment({ getPath: () => testState.userDataDir }))
vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => testState.fakeHomeDir
}))

// Prints the CODEX_HOME it was started with and the account its auth.json names, as Codex would use them.
const FAKE_APP_SERVER = `
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const home = process.env.CODEX_HOME
const auth = JSON.parse(readFileSync(join(home, 'auth.json'), 'utf-8'))
process.stdout.write(JSON.stringify({ home, account: auth.tokens.account_id, args: process.argv.slice(2) }))
`

const FakeAppServerReport = z.object({ home: z.string(), account: z.string() })

function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime-home service reads only getSettings and updateSettings, which the double implements.
  return store as unknown as Store
}

function bot(fields: Pick<Bot, 'id' | 'folderWorkspaceId'> & { codexAccountId?: string }): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: account pinning reads only id, folderWorkspaceId and codexAccountId.
  return fields as Bot
}

const opened: { close: () => void; dir: string }[] = []

afterEach(() => {
  for (const { close, dir } of opened.splice(0)) {
    close()
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('a bot’s Codex account', () => {
  beforeEach(() => setupRuntimeHomeTest())
  afterEach(() => teardownRuntimeHomeTest())

  async function rig() {
    const managed = (id: string) =>
      createManagedAuth(
        testState.userDataDir,
        `account-${id}`,
        createCodexAuthJson(`${id}@example.test`, `acct-${id}`, id)
      )
    const homes = { a: managed('a'), b: managed('b'), c: managed('c') }
    const store = createStore(
      createSettings({
        codexManagedAccounts: (['a', 'b', 'c'] as const).map((id) =>
          createCodexAccountRecord(`account-${id}`, `${id}@example.test`, `acct-${id}`, homes[id])
        ),
        activeCodexManagedAccountId: 'account-c',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-c', wsl: {} }
      })
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { CodexRuntimeHomeService } = await import('../codex-accounts/runtime-home-service')
    const { createCodexRuntimeHomeLaunchPreparation } =
      await import('../codex/configuration/homes/codex-runtime-home-launch-preparation')
    const { structuredAgentRuntimeMetadata } =
      await import('../runtime/agent-session/installation/structured-agent-runtime-metadata')
    const { pinnedAgentSessionAccountId } =
      await import('../../shared/agent-session/lifecycle/accounts/agent-session-account-home')
    const { createCodexStructuredLaunchResolver } =
      await import('../runtime/agent-session/launch/structured-agent-launch-composition.test-support')
    const { codexProviderHandle } =
      await import('../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding')
    const runtimeHome = new CodexRuntimeHomeService(asStore(store))
    const prepare = createCodexRuntimeHomeLaunchPreparation({
      getRuntimeHome: () => runtimeHome,
      getSettings: () => store.getSettings()
    })
    const metadata = structuredAgentRuntimeMetadata('codex')!
    const workspaces = mkdtempSync(join(tmpdir(), 'orca-bot-codex-workspaces-'))
    opened.push({ close: () => {}, dir: workspaces })
    const fakeAppServer = join(workspaces, 'fake-codex-app-server.cjs')
    writeFileSync(fakeAppServer, FAKE_APP_SERVER)
    // The host's account-home hop (structured-session-account-home), over the production services.
    const accountHome = (
      purpose: 'launch' | 'read',
      pinnedAccountId: string | null,
      workspacePath: string | null
    ): Promise<AgentSessionAccountHome> =>
      metadata.resolveAccountHome(
        {
          launchEnv: {},
          location: null,
          purpose,
          workspacePath: workspacePath ? async () => workspacePath : null,
          ...(pinnedAccountId ? { pinnedAccountId } : {})
        },
        {
          getClaudeConfigDirectory: () => null,
          prepareCodexLaunchHome: ({ launchEnv, accountId }) =>
            prepare(undefined, launchEnv, accountId ? { pinnedAccountId: accountId } : undefined),
          readCodexLaunchHome: ({ launchEnv, accountId }) =>
            runtimeHome.resolveHostCodexHomePathForLaunchReadOnly(launchEnv, accountId),
          workspaceTrustSettings: () => store.getSettings(),
          workspaceTrustRepoDecision: () => undefined,
          stateDirectory: testState.userDataDir,
          hostLaunchEnvironment: async () => ({}),
          hostSettings: () => store.getSettings()
        }
      )
    const records = new Map<string, AgentSessionRecord>()
    const resolveLaunch = createCodexStructuredLaunchResolver({
      store: {
        getRecord: (id) => records.get(id) ?? null,
        pinLaunchDirectory: async (id) => records.get(id)!
      },
      resolveWorkspacePath: async (workspaceId) => {
        const path = join(workspaces, workspaceId.replace(/[^a-z0-9-]/gi, '_'))
        mkdirSync(path, { recursive: true })
        return path
      },
      resolveLaunchArgs: () => [],
      resolveCommand: () => ({ command: process.execPath, prefixArgs: [fakeAppServer] }),
      prepareLaunchAccountHome: (record, launchDirectory) =>
        accountHome('launch', pinnedAgentSessionAccountId(record.accountHome), launchDirectory)
    })
    /** A new chat, founded as create founds one: its pin, then the account home it is created under. */
    const found = async (
      sessionId: string,
      workspaceId: string,
      pinnedAccountId: string | null
    ): Promise<AgentSessionRecord> => {
      const fixture = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
      const record: AgentSessionRecord = {
        ...fixture,
        provider: 'codex',
        location: { ...fixture.location, workspaceId },
        providerHandleChain: [],
        accountHome: await accountHome('launch', pinnedAccountId, null)
      }
      records.set(sessionId, record)
      return record
    }
    /** What the started app-server reports. */
    const start = async (sessionId: string) => {
      const record = records.get(sessionId)!
      const launch = await resolveLaunch({
        identity: {
          sessionId,
          workspaceId: record.location.workspaceId,
          hostId: 'local',
          agent: 'codex',
          providerHandle: null
        },
        spawnToken: 'spawn-owner'
      })
      const out = execFileSync(launch.command, launch.args, { env: launch.env, encoding: 'utf-8' })
      return FakeAppServerReport.parse(JSON.parse(out))
    }
    /** A cold resume: the chat proved a thread, its process is gone, and it starts again. */
    const proveThread = (sessionId: string, threadId: string) => {
      const record = records.get(sessionId)!
      records.set(sessionId, {
        ...record,
        providerHandleChain: [
          {
            linkId: `link-${threadId}`,
            origin: 'created',
            mintedAtFence: record.lease.runtimeFence,
            observedAt: 1_000,
            handle: codexProviderHandle(threadId)
          }
        ]
      })
    }
    return { homes, store, found, start, proveThread }
  }

  it('runs two bots’ chats and workers concurrently on their own accounts, keeps a resumed chat on its account, and fails clearly once that account is gone', async () => {
    const { homes, store, found, start, proveThread } = await rig()
    const { OrchestrationDb } = await import('../runtime/orchestration/db/orchestration-db')
    await import('../runtime/orchestration/db/contract-constants')
    await import('../runtime/orchestration/db/dispatch-row-writer')
    const { folderWorkspaceKey } = await import('../../shared/workspace/identity/workspace-scope')
    const { agentSessionConversationView } =
      await import('../../shared/agent-session/lifecycle/leases/agent-session-conversation-view')
    const { codexAccountPinForNewChat, dispatchBotCodexAccountId } =
      await import('./bot-codex-account')
    const { CodexPinnedAccountUnavailableError } =
      await import('../codex-accounts/managed-homes/codex-pinned-account-error')

    const bots = [
      bot({ id: 'bot-a', folderWorkspaceId: 'home-a', codexAccountId: 'account-a' }),
      bot({ id: 'bot-b', folderWorkspaceId: 'home-b', codexAccountId: 'account-b' }),
      bot({ id: 'bot-plain', folderWorkspaceId: 'home-plain' })
    ]
    const pinFor = (workspaceId: string, explicit?: string | null) =>
      codexAccountPinForNewChat({
        agent: 'codex',
        explicit: explicit ?? undefined,
        bots,
        workspaceId
      })

    // Each bot's own chat, in its home.
    const chatA = testOrcaSessionId('chat-a-session')
    const chatB = testOrcaSessionId('chat-b-session')
    const plainChat = testOrcaSessionId('plain-chat-session')
    await found(chatA, folderWorkspaceKey('home-a'), pinFor(folderWorkspaceKey('home-a')))
    await found(chatB, folderWorkspaceKey('home-b'), pinFor(folderWorkspaceKey('home-b')))
    await found(
      plainChat,
      folderWorkspaceKey('home-plain'),
      pinFor(folderWorkspaceKey('home-plain'))
    )

    // Each chat starts a worker in the same shared worktree; the Dispatches are registered A then B.
    const dir = mkdtempSync(join(tmpdir(), 'orca-bot-codex-db-'))
    const db = new OrchestrationDb(join(dir, 'orchestration.db'))
    opened.push({ close: () => db.close(), dir })
    const dispatchFrom = (creator: ReturnType<typeof testOrcaSessionId>, spec: string) =>
      db.createDispatchContext({
        taskId: db.createTask({ runId: 'run_legacy_local', spec }).id,
        assigneeHandle: `term_${spec}`,
        creator: { kind: 'session', orcaSessionId: creator },
        maxDepth: Number.MAX_SAFE_INTEGER
      }).id
    const dispatchA = dispatchFrom(chatA, 'worker-a')
    const dispatchB = dispatchFrom(chatB, 'worker-b')
    // A helper worker A's worker starts reports to Dispatch A.
    const helperOfA = dispatchFrom(testOrcaSessionId('worker-a-session'), 'helper-a')
    db.db
      .prepare('UPDATE dispatch_contexts SET creator_dispatch_id = ? WHERE id = ?')
      .run(dispatchA, helperOfA)
    const recordReader = {
      getRecord: (id: string) => {
        const home = id === chatA ? 'home-a' : id === chatB ? 'home-b' : null
        if (!home) {
          return null
        }
        const fixture = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: id }))
        return agentSessionConversationView({
          ...fixture,
          location: {
            ...fixture.location,
            workspaceId: folderWorkspaceKey(home),
            workspaceKind: 'folder'
          }
        })
      },
      listRecords: () => []
    }
    // Workers are created in the opposite order: each takes its own Dispatch's bot, never the latest.
    const workerB = testOrcaSessionId('worker-b-session')
    const workerA = testOrcaSessionId('worker-a-session')
    const helperA = testOrcaSessionId('helper-a-session')
    const sharedWorktree = 'worktree-shared'
    await found(
      workerB,
      sharedWorktree,
      pinFor(sharedWorktree, dispatchBotCodexAccountId(db, dispatchB, bots, recordReader))
    )
    await found(
      workerA,
      sharedWorktree,
      pinFor(sharedWorktree, dispatchBotCodexAccountId(db, dispatchA, bots, recordReader))
    )
    await found(
      helperA,
      sharedWorktree,
      pinFor(sharedWorktree, dispatchBotCodexAccountId(db, helperOfA, bots, recordReader))
    )

    const first = await Promise.all([chatA, chatB, workerA, workerB, helperA, plainChat].map(start))
    expect(first.map(({ home, account }) => [home, account])).toEqual([
      [homes.a, 'acct-a'],
      [homes.b, 'acct-b'],
      [homes.a, 'acct-a'],
      [homes.b, 'acct-b'],
      [homes.a, 'acct-a'],
      // A bot with no account, like any chat, follows the selection.
      [homes.c, 'acct-c']
    ])
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.host).toBe('account-c')

    // The owner moves the selection to B and gives bot A account C.
    store.updateSettings({
      activeCodexManagedAccountId: 'account-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
    })
    bots[0] = bot({ id: 'bot-a', folderWorkspaceId: 'home-a', codexAccountId: 'account-c' })
    proveThread(chatA, 'thread-a')
    proveThread(workerA, 'thread-worker-a')
    const newChatA = testOrcaSessionId('chat-a-new-session')
    await found(newChatA, folderWorkspaceKey('home-a'), pinFor(folderWorkspaceKey('home-a')))
    const resumed = await Promise.all([chatA, workerA, newChatA, plainChat].map(start))
    expect(resumed.map(({ account }) => account)).toEqual([
      // Resumed in the account it was pinned to, not the bot's new one nor the selection.
      'acct-a',
      'acct-a',
      // A chat made after the change starts on the bot's new account.
      'acct-c',
      // The unassigned chat followed the selection.
      'acct-b'
    ])

    // Account A is removed while B's chat and worker keep going.
    store.updateSettings({
      codexManagedAccounts: store
        .getSettings()
        .codexManagedAccounts.filter(({ id }) => id !== 'account-a')
    })
    const [lostA, keptB, keptWorkerB] = await Promise.allSettled([
      start(chatA),
      start(chatB),
      start(workerB)
    ])
    expect(lostA.status === 'rejected' && lostA.reason).toBeInstanceOf(
      CodexPinnedAccountUnavailableError
    )
    expect(keptB.status === 'fulfilled' && keptB.value.account).toBe('acct-b')
    expect(keptWorkerB.status === 'fulfilled' && keptWorkerB.value.account).toBe('acct-b')
  })
})
