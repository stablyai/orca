import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import { CODEX_CHAT_ACCOUNT_METHODS } from '../../../../runtime/rpc/methods/accounts/codex-chat-accounts'
import { eraseRpcMethods, type RpcContext } from '../../../../runtime/rpc/core'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import { usageLimitContinueMutation } from '../../recovery/structured-agent-session-usage-limit-continue-message'
import { requestedAgentSessionAccount } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-override'

const RESET = NOW + 60_000
let rig: QueuedMessageTestRig | undefined
let accountFixture: string | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  vi.unstubAllEnvs()
  if (accountFixture) {
    await rm(accountFixture, { recursive: true, force: true })
    accountFixture = undefined
  }
})

const selectChatAccount = eraseRpcMethods(CODEX_CHAT_ACCOUNT_METHODS).find(
  ({ name }) => name === 'accounts.selectForChat'
)!

function reading(usedPercent: number, updatedAt: number): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: { usedPercent, windowMinutes: 10_080, resetsAt: RESET, resetDescription: null },
    updatedAt,
    error: null,
    status: 'ok'
  }
}

it('resumes a live usage-held chat once on the scoped destination after its spent quota clears', async () => {
  accountFixture = await mkdtemp(join(tmpdir(), 'orca-scoped-codex-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', accountFixture)
  let clock = NOW
  const from = { variable: 'CODEX_HOME' as const, path: join(accountFixture, 'a') }
  const to = { variable: 'CODEX_HOME' as const, path: join(accountFixture, 'b') }
  const rollouts = join(from.path, 'sessions', '2026', '12', '01')
  await mkdir(rollouts, { recursive: true })
  await writeFile(join(rollouts, `rollout-2026-12-01T10-00-00-${THREAD}.jsonl`), '{}\n')
  await mkdir(to.path)
  const destinationReset = RESET + 60_000
  const spentReading: ProviderRateLimits = {
    ...reading(100, NOW),
    weekly: { ...reading(100, NOW).weekly!, resetsAt: destinationReset },
    usageMetadata: { readingAccount: { accountId: 'b', runtime: 'host', wslDistro: null } }
  }
  let destinationReading: ProviderRateLimits | null = spentReading
  const settings = {
    codexManagedAccounts: [
      {
        id: 'b',
        email: 'b@example.test',
        managedHomePath: to.path,
        createdAt: NOW,
        updatedAt: NOW,
        lastAuthenticatedAt: NOW
      }
    ]
  }
  const activeSource = { home: from.path, provenance: 'a' }
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: () => activeSource,
      usageReading: () => reading(100, clock),
      requestUsageReading: () => false,
      readInactiveCodexUsage: (id) => (id === 'b' ? destinationReading : null),
      requestScopedCodexUsage: () => {
        if (destinationReading === null) {
          destinationReading = { ...spentReading, status: 'error', error: 'offline' }
        }
        return true
      }
    }),
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({})
  })
  let launchHome = from
  rig = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    acquiredAccountHome: () => launchHome,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...sources
    }
  })
  const { host, store, submission } = rig
  host.deps.launchAccountHome = async (record) =>
    requestedAgentSessionAccount(record)?.kind === 'managed' ? to : from
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const original = store.getRecord(SESSION)!.launchedAccount!
  const child = () => host.collaboratorsForTests().sessions.get(SESSION)?.child
  const originalChild = child()
  expect(original.accountHome).toEqual(from)
  setStructuredAgentSessionHost(host)
  const context: RpcContext = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the local RPC needs only the account and settings reads supplied by this fixture.
    runtime: {
      requireStore: () => ({ getSettings: () => settings }),
      readCodexChatAccountRoster: async () => ({
        accounts: settings.codexManagedAccounts,
        activeAccountId: 'a'
      }),
      assertCodexChatAccountSignedIn: async () => {},
      resolveStructuredAgentLaunchAccountHome: host.deps.launchAccountHome
    } as unknown as RpcContext['runtime']
  }
  const select = (account: string) =>
    selectChatAccount.handler({ sessionId: SESSION, account }, context)
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'usage-limited' },
    { kind: 'turn', turnId: 'usage-limited', state: 'running' },
    { fence: original.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await eventually(() => expect(store.getRecord(SESSION)?.lastTurn?.state).toBe('open'))
  await expect(select('b')).resolves.toMatchObject({ followsHost: false })
  await host.serialize(SESSION, async () => {})
  expect(child()).toBe(originalChild)
  await expect(select('default')).resolves.toMatchObject({ followsHost: true })
  await appendUsageLimitedTurn(journal, { fence: original.fence, resetsAt: NOW + 600_000 })
  await eventually(() => expect(store.getRecord(SESSION)?.lastTurn?.state).toBe('settled'))
  await expect(select('b')).resolves.toMatchObject({ followsHost: false })
  await eventually(() => expect(child()).toBeNull())
  launchHome = to
  const continued = async () =>
    (await journal.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
  clock = NOW + 20_000
  await eventually(async () => {
    await host.usageLimitContinue.tick()
    expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({
      continueAt: destinationReset
    })
  })
  destinationReading = null
  clock += 10_000
  await host.usageLimitContinue.tick()
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({
    continueAt: destinationReset,
    limitedAccount: 'b@example.test'
  })
  expect(await continued()).toEqual([])
  clock = destinationReset + 20_000
  await host.usageLimitContinue.tick()
  expect(destinationReading).toMatchObject({ status: 'error' })
  expect(await continued()).toEqual([])
  clock += 60_000
  destinationReading = { ...spentReading, ...reading(0, clock) }
  await host.usageLimitContinue.tick()
  const sent = await continued()
  expect(sent).toHaveLength(1)
  await eventually(() =>
    expect(store.getRecord(SESSION)?.launchedAccount).toEqual({
      fence: original.fence + 2,
      accountHome: to
    })
  )
  await eventually(async () =>
    expect((await submission(sent[0]!.clientMessageId))?.handedOverAt).toBeDefined()
  )
  clock += 20_000
  await host.usageLimitContinue.tick()
  expect(await continued()).toHaveLength(1)
})

async function relaunchedChat(reset: number | null = RESET) {
  let clock = NOW
  let enabled = true
  let homePath = join(tmpdir(), 'orca-usage-fixture', 'a')
  const nextHome = join(tmpdir(), 'orca-usage-fixture', 'b')
  const readingSource = { home: nextHome, provenance: 'fixture' }
  const settings = {}
  let limits: ProviderRateLimits | null = null
  const requested: unknown[] = []
  const accountHome = () => ({ variable: 'CODEX_HOME' as const, path: homePath })
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: () => (limits ? readingSource : null),
      usageReading: () => limits,
      requestUsageReading: (_provider, options) => {
        requested.push(options)
        return true
      }
    }),
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({}),
    processEnvironment: {}
  })
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    acquiredAccountHome: accountHome,
    usageLimitAutoContinue: {
      isEnabled: () => enabled,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...sources
    }
  })
  rig = current
  const { host, store } = current
  host.deps.launchAccountHome = async () => accountHome()
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  const attach = (expectedFence: number) =>
    host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(expectedFence))
  const ready = () =>
    eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
  await ready()
  await store.setSessionTabVisibility(SESSION, true)
  const journal = (await host.conversation(SESSION)).journal
  const cutFence = fence()
  await appendUsageLimitedTurn(journal, { fence: cutFence, resetsAt: reset })

  const rest = () => {
    const { lifetime } = host.collaboratorsForTests()
    return host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
  }
  const relaunch = async () => {
    const previous = fence()
    await rest()
    expect(await attach(fence())).toMatchObject({ ok: true })
    await ready()
    expect(store.getRecord(SESSION)?.launchedAccount).toEqual({
      fence: fence(),
      accountHome: accountHome()
    })
    expect(fence()).toBeGreaterThan(previous)
  }

  homePath = nextHome
  await relaunch()
  expect(await journal.reads.usageLimitCut()).toMatchObject({
    fence: cutFence,
    ...(reset === null ? {} : { resetsAt: reset })
  })

  return {
    current,
    fence,
    host,
    journal,
    relaunch,
    rest,
    requested,
    setEnabled: (next: boolean) => {
      enabled = next
    },
    pass: async (offset: number, next: ProviderRateLimits | null) => {
      clock = NOW + offset
      limits = next
      await host.usageLimitContinue.tick()
      return (await journal.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
    }
  }
}

it('resumes on fresh quota after a relaunch and delivers the mail held behind the failed turn', async () => {
  const { current, fence, journal, pass, rest } = await relaunchedChat()
  const mail = await current.send('check the build', 'queue-if-active', {
    internal: true,
    from: { kind: 'agent', senders: [], orchestration: null }
  }).result
  if (!mail.ok || !('queued' in mail.value)) {
    throw new Error('Expected mail to queue behind the failed turn')
  }
  const card = mail.value.queued.messageId
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
  await rest()
  expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])
  const sent = await pass(20_000, reading(0, NOW + 20_000))
  expect(sent).toHaveLength(1)
  const id = sent[0]!.clientMessageId
  await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
  expect(await current.handoff(card)).toBeUndefined()
  await current.settleAccepted(id, 'continued')
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'completed-continue', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'completed-continue',
      userItemId: agentJournalSubmissionKey(id),
      state: 'completed',
      outcome: 'success',
      startedAt: NOW + 20_000,
      completedAt: NOW + 20_000
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await eventually(async () => expect((await current.handoff(card))?.handedOverAt).toBeDefined())
})

it('discards stale quota when the chat relaunches while its account is being resolved', async () => {
  const { host, pass, relaunch } = await relaunchedChat()
  const stale = reading(0, NOW - 1)
  expect(await pass(5_000, stale)).toEqual([])
  const resolve = host.deps.launchAccountHome!
  host.deps.launchAccountHome = async (...args) => {
    host.deps.launchAccountHome = resolve
    await relaunch()
    return resolve(...args)
  }
  expect(await pass(20_000, stale)).toEqual([])
  expect(await pass(25_000, stale)).toEqual([])
  expect(await pass(30_000, reading(0, NOW + 30_000))).toEqual([])
  expect(await pass(45_000, reading(0, NOW + 45_000))).toHaveLength(1)
})

it('discards stale quota when the chat relaunches before the retry is admitted', async () => {
  const { host, pass, relaunch } = await relaunchedChat()
  const stale = reading(0, NOW + 5_000)
  expect(await pass(5_000, stale)).toEqual([])
  const send = host.send
  host.send = async (...args) => {
    host.send = send
    await relaunch()
    return send(...args)
  }
  expect(await pass(20_000, stale)).toEqual([])
  expect(await pass(25_000, reading(0, NOW + 25_000))).toEqual([])
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ continueAt: NOW + 25_000 })
})

// Startup must commit ownership before this recovery race can reach journal admission.
it('refuses a continue when startup proves a new launch before the journal accepts it', async () => {
  const { current, journal, pass, rest } = await relaunchedChat()
  const { store } = current
  await rest()
  const previous = store.getRecord(SESSION)!
  const { record } = await store.reserveOwner({
    sessionId: SESSION,
    location: previous.location,
    provider: previous.provider,
    accountHome: previous.accountHome,
    expectedFence: previous.lease.runtimeFence,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'indeterminate', reason: 'fixture' },
    spawnToken: 'next-start',
    operation: {
      callerKey: QUEUED_RIG_CALLER.callerKey,
      operationId: hostTestOperationId(),
      fingerprint: 'reserve-next-start'
    },
    now: NOW
  })
  const fence = record.lease.runtimeFence
  await store.commitProcessIdentity({
    sessionId: SESSION,
    fence,
    process: { hostId: 'local', pid: 4242, processStartTimeMs: NOW, spawnToken: 'next-start' },
    now: NOW
  })
  expect(record.launchedAccount!.fence).toBeLessThan(fence)
  expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])

  const write = journal.write.bind(journal)
  let attempted: string | undefined
  journal.write = async (operation, prepare) => {
    if (operation.kind === 'send-admission' && operation.continuationOfTurnItemId) {
      attempted = operation.input.clientMessageId
      await store.proveOwner({
        sessionId: SESSION,
        fence,
        launchedAccountHome: previous.accountHome,
        now: NOW + 20_000
      })
    }
    return write(operation, prepare)
  }
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  expect(attempted).toBeDefined()
  expect(store.getRecord(SESSION)?.launchedAccount?.fence).toBe(fence)
  expect(await journal.reads.submission(attempted!)).toBeUndefined()
}, 90_000)

it('holds a retry when the account is exhausted without waking an idle reading', async () => {
  const { pass, requested } = await relaunchedChat()
  expect(await pass(5_000, null)).toEqual([])
  expect(requested).toEqual([])
  expect(await pass(20_000, reading(100, NOW + 20_000))).toEqual([])
  expect(await pass(45_000, reading(100, NOW + 45_000))).toEqual([])
})

it('continues a known-reset relaunched cut after its normal reading wait', async () => {
  const { pass, requested } = await relaunchedChat()
  expect(await pass(75_000, null)).toEqual([])
  expect(requested).toContainEqual({})
  expect(await pass(195_000, null)).toHaveLength(1)
})

it('reads the switched account once and requires fresh room before a resetless relaunched cut continues', async () => {
  const { current, host, pass, requested } = await relaunchedChat(null)
  expect(await pass(5_000, null)).toEqual([])
  expect(requested).toEqual([{ notWithinMs: 600_000 }])
  expect(await host.readUsageLimitContinue(SESSION)).toBeUndefined()
  expect(
    await pass(20_000, { ...reading(0, NOW + 20_000), status: 'error', error: 'offline' })
  ).toEqual([])
  expect(await pass(35_000, reading(0, NOW - 1))).toEqual([])
  expect(await pass(50_000, { ...reading(0, NOW + 50_000), weekly: null })).toEqual([])
  expect(requested).toEqual([{ notWithinMs: 600_000 }])
  const sent = await pass(65_000, reading(0, NOW + 65_000))
  expect(sent).toHaveLength(1)
  await eventually(async () =>
    expect((await current.submission(sent[0]!.clientMessageId))?.handedOverAt).toBeDefined()
  )
})

it('publishes no continue time for a resetless relaunched cut while auto-continue is off', async () => {
  const { host, pass, setEnabled } = await relaunchedChat(null)
  setEnabled(false)
  expect(await pass(5_000, null)).toEqual([])
  expect(await host.readUsageLimitContinue(SESSION)).toBeUndefined()
})

it('continues a resetless relaunched cut when fresh room arrives after a day held', async () => {
  const { current, pass } = await relaunchedChat(null)
  const roomAt = NOW + NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS + 5_000
  const sent = await pass(NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS + 5_000, reading(0, roomAt))
  expect(sent).toHaveLength(1)
  await eventually(async () =>
    expect((await current.submission(sent[0]!.clientMessageId))?.handedOverAt).toBeDefined()
  )
})

it('requests room for a resetless relaunch after its synthetic reset is overdue', async () => {
  const { pass, requested } = await relaunchedChat(null)
  await pass(NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS + 5_000, null)
  expect(requested).toEqual([{ notWithinMs: 600_000 }])
})

it('continues a resetless relaunched cut when room follows a day-old unknown spent window', async () => {
  const { current, pass } = await relaunchedChat(null)
  expect(
    await pass(5_000, {
      ...reading(100, NOW + 5_000),
      weekly: { usedPercent: 100, windowMinutes: 10_080, resetsAt: null, resetDescription: null }
    })
  ).toEqual([])
  const roomAt = NOW + NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS + 10_000
  const sent = await pass(NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS + 10_000, reading(0, roomAt))
  expect(sent).toHaveLength(1)
  await eventually(async () =>
    expect((await current.submission(sent[0]!.clientMessageId))?.handedOverAt).toBeDefined()
  )
})

it.each([
  { name: 'foreground native chat', background: false },
  { name: 'background chat', background: true }
])(
  'caps resetless continuations after switch-derived resets in a $name',
  async ({ background }) => {
    const { current, fence, host, journal, pass, relaunch } = await relaunchedChat(null)
    if (background) {
      await current.store.setSessionTabVisibility(SESSION, false, undefined, { background: true })
    }

    for (let count = 0; count < 5; count++) {
      const cut = await journal.reads.usageLimitCut()
      expect(cut).toMatchObject({ chain: count })
      const mutation = await usageLimitContinueMutation({
        sessionId: SESSION,
        cut: { ...cut!, resetsAt: NOW + (count + 1) * 60_000, resetFromSwitch: true },
        at: NOW + count,
        expectedRuntimeFence: fence()
      })
      const id = mutation.envelope.clientOperationId
      expect(await host.send(QUEUED_RIG_CALLER, mutation)).toMatchObject({ ok: true })
      await current.settleAccepted(id, id)
      await appendUsageLimitedTurn(journal, {
        fence: fence(),
        resetsAt: null,
        name: `resetless-${count}`,
        at: NOW + count + 1,
        userItemId: agentJournalSubmissionKey(id)
      })
    }

    expect(await journal.reads.usageLimitCut()).toMatchObject({ chain: 5 })
    await relaunch()
    expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])
    expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
    expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'failed' })
  }
)
