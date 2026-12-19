import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { encodeAccountCooldownKey } from '../../../shared/agent-accounts/account-cooldown-codec'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionLaunchedAccount } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { automaticAccountSwitchAfter } from '../../../shared/settings/host-owned-settings'
import {
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { ensureAgentSessionAttachmentClaimTables } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainDispatch } from '../../native-chat/agent-session-journal/journal-domain-dispatch'
import { applyJournalDomainItem } from '../../native-chat/agent-session-journal/journal-domain-item'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/journal-domain-schema'
import { applyJournalDomainSubmission } from '../../native-chat/agent-session-journal/journal-domain-submission-admission'
import type { JournalSubmissionInput } from '../../native-chat/agent-session-journal/journal-store-contracts'
import { JournalSqlScope } from '../../native-chat/agent-session-journal/journal-sql-scope'
import { readJournalSqlSignedOutContinue } from '../../native-chat/agent-session-journal/journal-sql-signed-out-continue'
import { JournalSqlStatusContext } from '../../native-chat/agent-session-journal/journal-sql-status-context'
import { readJournalSqlUsageLimitCut } from '../../native-chat/agent-session-journal/journal-sql-status-cuts'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import {
  usageLimitContinueMessageId,
  usageLimitContinueTag
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import Database from '../../sqlite/sync-database'
import {
  automaticSwitchCutIdentity,
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit,
  type AutomaticAccountSwitchCut
} from './automatic-account-switch'
import type { AutomaticSwitchAdapter, AutomaticSwitchProvider } from './automatic-switch-adapter'
import {
  automaticSwitchStopMarker,
  isSignedOutContinueAllowed,
  onwardAdapterMethods,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import { buildOnwardSwitchCut } from './automatic-switch-onward-cuts'
import type { ManagedSwitchDeps } from './automatic-switch-onward-return'
import { HostAccountMutationQueue, hostSelectionId } from './host-account-mutation-queue'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return { ...actual, readFile: vi.fn(actual.readFile) }
})
vi.mock('../../rate-limits/providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn(() => {
    throw new Error('no usage fetch during an automatic switch')
  })
}))

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000
const RESET = NOW + HOUR
const A_COOLDOWN = encodeAccountCooldownKey('codex', { kind: 'managed', id: 'a' })!
const target = { sessionId: 'chat-1', epoch: 'e' }
const facts = {
  identity: {
    ...target,
    workspaceId: 'workspace',
    hostId: 'host',
    agent: 'codex' as const,
    providerHandle: null
  }
}

let dir = ''
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-onward-return-'))
  db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('workspace','chat-1','e',10,1)`
  ).run()
})

afterEach(() => {
  vi.useRealTimers()
  db.close()
  rmSync(dir, { recursive: true, force: true })
  vi.mocked(readFile).mockClear()
})

const inWriter = (write: () => void) => {
  db.exec('BEGIN IMMEDIATE')
  write()
  db.exec('COMMIT')
}

function appendItem(itemId: string, body: AgentJournalItemBody, fence: number, turn?: string) {
  const identity = { provider: 'codex' as const, threadId: 't', turnId: itemId, ordinal: 0 }
  inWriter(() =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity,
        body,
        options: {
          fence,
          turnScope: turn ? { kind: 'turn', turnItemId: turn } : { kind: 'thread' }
        }
      },
      NOW
    )
  )
  return agentJournalItemKey(identity)
}

function submit(
  clientMessageId: string,
  origin: 'host' | 'client',
  fence: number,
  at: number,
  usageLimitContinuation?: { turnItemId: string; resetsAt: number; resetFromSwitch: true }
) {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'go' }]
  }
  const input: JournalSubmissionInput = {
    clientMessageId,
    body,
    payloadFingerprint: agentSessionSendBodyFingerprint('chat-1', body),
    fence,
    handoverRecorded: true,
    origin,
    ...(usageLimitContinuation && { usageLimitContinuation }),
    source: { kind: 'user' as const }
  }
  inWriter(() => {
    applyJournalDomainSubmission(db, dir, target, { kind: 'submission', input }, facts, at)
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: { clientMessageId, fence, state: 'accepted', providerIdentity: null }
      },
      at
    )
  })
}

function failTurn(
  id: string,
  clientMessageId: string,
  fence: number,
  at: number,
  failure: ReturnType<typeof agentSessionFailureFact>
) {
  const turnItemId = appendItem(
    id,
    {
      kind: 'turn',
      turnId: id,
      userItemId: agentJournalSubmissionKey(clientMessageId),
      state: 'completed',
      outcome: 'failure',
      startedAt: at - 400,
      completedAt: at
    },
    fence
  )
  const words = agentSessionFailureWords(failure, { surface: 'row' })
  appendItem(`status-${id}`, { kind: 'status', ...words, tone: 'error' }, fence, turnItemId)
  return turnItemId
}

const pinLaunch = (launched: AgentSessionLaunchedAccount) =>
  db
    .prepare(
      `INSERT INTO agent_session_records(session_id, record_json) VALUES ('chat-1', ?)
       ON CONFLICT(session_id) DO UPDATE SET record_json=excluded.record_json`
    )
    .run(JSON.stringify({ launchedAccount: launched }))

const journalCuts = () => {
  const ctx = new JournalSqlStatusContext(new JournalSqlScope(db, target.sessionId, target.epoch))
  return {
    limited: readJournalSqlUsageLimitCut(ctx),
    signedOut: readJournalSqlSignedOutContinue(ctx)
  }
}

function codexAuth(email: string, id: string): string {
  const claims = { email, 'https://api.openai.com/auth': { workspace_account_id: `ws-${id}` } }
  const idToken = [encodeJwtPart({ alg: 'none', typ: 'JWT' }), encodeJwtPart(claims), ''].join('.')
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      account_id: `provider-${id}`,
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
      id_token: idToken
    }
  })
}

/** Saved accounts a (limited), b (the dead backup the switch picks) and c (signed out). */
function makeScenario() {
  installFakeAppEnvironment({ getPath: () => dir })
  const accounts: CodexManagedAccount[] = ['a', 'b', 'c'].map((id) => ({
    id,
    email: `${id}@example.test`,
    managedHomePath: createManagedAuth(dir, id, codexAuth(`${id}@example.test`, id)),
    providerAccountId: `provider-${id}`,
    workspaceAccountId: `ws-${id}`,
    workspaceLabel: null,
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
    lastAuthenticatedAt: NOW - HOUR,
    ...(id === 'c' ? { signedOutAt: NOW - 30_000 } : {})
  }))
  const homeOf = (id: string) => ({
    variable: 'CODEX_HOME' as const,
    path: accounts.find((a) => a.id === id)!.managedHomePath
  })
  const launched = (fence: number, id: string): AgentSessionLaunchedAccount => ({
    fence,
    accountHome: homeOf(id),
    accountId: id,
    route: 'managed'
  })
  let settings = {
    ...getDefaultSettings(dir),
    automaticAccountSwitching: true,
    codexManagedAccounts: accounts,
    activeCodexManagedAccountId: 'a',
    activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {} },
    providerAccountOrder: { codex: ['a', 'b', 'c'] }
  }
  const queue = new HostAccountMutationQueue('codex', {
    getSettings: () => settings,
    updateSettings: (patch) => {
      settings = { ...settings, ...patch }
    }
  })
  const pick = (id: string) => {
    settings = {
      ...settings,
      activeCodexManagedAccountId: id,
      activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
    }
  }
  let beforeSelect: () => Promise<void> = async () => {}
  let afterSelect: () => Promise<void> = async () => {}
  let rateLimits: ManagedSwitchDeps['rateLimits'] = null
  let beforeAdmit: () => Promise<void> = async () => {}
  let admission: Promise<unknown> | undefined
  let selects = 0
  const run = (cut: AutomaticAccountSwitchCut, now: number) =>
    switchAccountAfterLimit(
      {
        provider: 'codex',
        cuts: [cut],
        isCurrent: () => true,
        commitAtCut: (_cut, go) => {
          const ran = beforeAdmit().then(go)
          admission = ran
          return ran
        }
      },
      {
        lane: MANAGED_ACCOUNT_LANES.codex,
        settings: () => settings,
        saveState: (patch) => {
          settings = { ...settings, ...patch }
        },
        get rateLimits() {
          return rateLimits
        },
        markSignedOut: (accountId, signedOutAt) =>
          queue.person(async () => {
            settings = {
              ...settings,
              codexManagedAccounts: settings.codexManagedAccounts.map((a) =>
                a.id === accountId ? { ...a, signedOutAt } : a
              )
            }
          }),
        launchEnv: () => ({}),
        launchHome: async () => homeOf(hostSelectionId('codex', settings)!),
        transcript: async () => undefined,
        canPrepare: queue.idle,
        select: (id, beforeCommit) => {
          selects++
          return queue.automaticSwitchIfIdle(async (stillIdle) => {
            await beforeSelect()
            beforeCommit(stillIdle)
            pick(id)
            await afterSelect()
            return { activeAccountId: id }
          })
        },
        now: () => now
      }
    )
  const adapter: AutomaticSwitchAdapter = {
    provider: 'codex',
    label: 'Codex',
    after: () => automaticAccountSwitchAfter(settings, 'codex'),
    idle: queue.idle,
    stateKey: () => '',
    switch: async () => undefined,
    ...onwardAdapterMethods('codex', () => settings),
    targetHold: switchTargetHold(
      'codex',
      () => settings,
      () => null
    )
  }

  /** The limited root turn runs on a; the automatic switch moves the host to b. */
  async function limitOnA() {
    pinLaunch(launched(1, 'a'))
    submit('user-1', 'client', 1, NOW - 10_000)
    const failure = agentSessionFailureFact('usageLimitReached', {
      usageLimit: { resetsAt: RESET }
    })
    const turnItemId = failTurn('turn-1', 'user-1', 1, NOW - 5_000, failure)
    const limited = journalCuts().limited!
    expect(limited.launchAccount).toMatchObject({ accountId: 'a', route: 'managed' })
    const record = agentSessionRecordFixture({
      sessionId: 'chat-1',
      provider: 'codex',
      accountHome: homeOf('a'),
      launchedAccount: launched(1, 'a')
    })
    const first: AutomaticAccountSwitchCut = {
      id: 'chat-1',
      record,
      home: homeOf('a'),
      cut: { ...limited, turnEndedAt: limited.turnEndedAt! },
      sourceProof: { kind: 'managed', accountId: 'a' },
      launchedAccountId: 'a'
    }
    expect(await run(first, NOW)).toMatchObject({ movedTo: 'b@example.test' })
    expect(settings.accountCooldowns?.codex?.[A_COOLDOWN]).toBe(RESET)
    return { turnItemId, cutId: automaticSwitchCutIdentity('chat-1', first.cut) }
  }

  /** The continue launches on b and ends with a sign-in failure: an actual failed turn on b. */
  function failSignInOnB(turnItemId: string, cutId: string) {
    const tag = usageLimitContinueTag({ turnItemId, resetsAt: RESET })
    const continueId = usageLimitContinueMessageId(NOW, tag, '0000000000000001')
    submit(continueId, 'host', 2, NOW + 1_000, {
      turnItemId,
      resetsAt: RESET,
      resetFromSwitch: true
    })
    failTurn('turn-2', continueId, 2, NOW + 1_500, agentSessionFailureFact('notSignedIn'))
    const signedOut = journalCuts().signedOut!
    expect(signedOut.signedOut).toMatchObject({ fence: 2, rootLaunchAccount: { accountId: 'a' } })
    const record = agentSessionRecordFixture({
      sessionId: 'chat-1',
      provider: 'codex',
      accountHome: homeOf('a'),
      launchedAccount: launched(2, 'b')
    })
    const cut = { ...signedOut, resetsAt: signedOut.resetsAt!, turnEndedAt: signedOut.turnEndedAt! }
    const onward = buildOnwardSwitchCut('chat-1', record, cut, cutId, adapter)!
    expect(onward.onward).toMatchObject({ accountId: 'b' })
    return { onward, record, cut }
  }

  const authReadsOf = (id: string) =>
    vi
      .mocked(readFile)
      .mock.calls.filter(([path]) => String(path).endsWith(join(id, 'home', 'auth.json'))).length

  return {
    accounts,
    homeOf,
    run,
    adapter,
    queue,
    limitOnA,
    failSignInOnB,
    authReadsOf,
    settings: () => settings,
    update: (patch: Partial<typeof settings>) => {
      settings = { ...settings, ...patch }
    },
    gateSelect: (gate: () => Promise<void>) => {
      beforeSelect = gate
    },
    afterSelect: (hook: () => Promise<void>) => {
      afterSelect = hook
    },
    cacheUsage: (cached: ManagedSwitchDeps['rateLimits']) => {
      rateLimits = cached
    },
    gateAdmission: (gate: () => Promise<void>) => {
      beforeAdmit = gate
    },
    admission: () => admission,
    selects: () => selects
  }
}

it('returns the host to the limited account after its backup fails sign-in, and the chat waits there for the reset', async () => {
  const s = makeScenario()
  const { turnItemId, cutId } = await s.limitOnA()
  const { onward, record, cut } = s.failSignInOnB(turnItemId, cutId)

  expect(await s.run(onward, NOW + 2_000)).toMatchObject({
    movedFrom: 'b@example.test',
    movedTo: 'a@example.test',
    hop: 1
  })
  expect(hostSelectionId('codex', s.settings())).toBe('a')
  expect(s.settings().codexManagedAccounts.find((a) => a.id === 'b')?.signedOutAt).toBe(NOW + 1_500)
  expect(s.settings().automaticAccountSwitchHandledCuts?.codex?.join()).toContain(':stop')
  expect(s.settings().accountCooldowns?.codex?.[A_COOLDOWN]).toBe(RESET)
  expect(s.authReadsOf('a')).toBe(1)

  const host = {
    store: { getRecord: () => record },
    launchAccountHome: async () => s.homeOf(hostSelectionId('codex', s.settings())!),
    usageLimitAutoContinue: {
      isEnabled: () => true,
      subscribe: () => () => {},
      isWorkspaceAsleep: () => false,
      launchAccountId: () => hostSelectionId('codex', s.settings()) ?? undefined,
      automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
        ['codex', s.adapter]
      ])
    }
  }
  expect(isSignedOutContinueAllowed(host, 'chat-1', cut)).toBe(true)
  const holds = new UsageLimitAccountHolds()
  holds.beginPass(NOW + 3_000)
  await holds.attribute('chat-1', host, cut, NOW + 3_000)
  expect(holds.verdict('chat-1', cut, NOW + 3_000).resetsAt).toBe(RESET)
  expect(holds.ready('chat-1', cut, NOW + 3_000)).toBe(false)
  expect(holds.ready('chat-1', cut, RESET - 1)).toBe(false)
})

it('login guard: returns when the limited origin passes its one login check', async () => {
  const s = makeScenario()
  const { turnItemId, cutId } = await s.limitOnA()
  vi.mocked(readFile).mockClear()
  expect(await s.run(s.failSignInOnB(turnItemId, cutId).onward, NOW + 2_000)).toMatchObject({
    movedTo: 'a@example.test'
  })
  expect(s.authReadsOf('a')).toBe(1)
})

it('login guard: never re-reads an origin login the resolver rejected in the same run', async () => {
  // a's limit mark lapsed, so the resolver itself read a's login and rejected it.
  const rejected = makeScenario()
  const r = await rejected.limitOnA()
  const rejectedCut = rejected.failSignInOnB(r.turnItemId, r.cutId).onward
  rejected.update({ accountCooldowns: { codex: {} } })
  writeFileSync(join(rejected.homeOf('a').path, 'auth.json'), codexAuth('x@example.test', 'x'))
  expect(await rejected.run(rejectedCut, NOW + 2_000)).toMatchObject({
    reasons: [{ reason: 'not-signed-in', onwardFrom: 'b@example.test' }]
  })
  expect(hostSelectionId('codex', rejected.settings())).toBe('b')
  expect(rejected.authReadsOf('a')).toBe(1)
})

it('login guard: stops on b when the limited origin fails its one login check, and a replay reads nothing again', async () => {
  const s = makeScenario()
  const { turnItemId, cutId } = await s.limitOnA()
  const { onward } = s.failSignInOnB(turnItemId, cutId)
  writeFileSync(join(s.homeOf('a').path, 'auth.json'), codexAuth('x@example.test', 'x'))
  vi.mocked(readFile).mockClear()

  expect(await s.run(onward, NOW + 2_000)).toMatchObject({
    reasons: [{ reason: 'all-cooling-down', onwardFrom: 'b@example.test', hop: 1 }]
  })
  expect(hostSelectionId('codex', s.settings())).toBe('b')
  expect(s.settings().automaticAccountSwitchHandledCuts?.codex?.join()).toContain(':stop')
  expect(s.authReadsOf('a')).toBe(1)

  expect(await s.run(onward, NOW + 3_000)).toBeUndefined()
  expect(s.authReadsOf('a')).toBe(1)
  expect(hostSelectionId('codex', s.settings())).toBe('b')
})

it('lets a person pick queued behind the return win over it', async () => {
  const s = makeScenario()
  const { turnItemId, cutId } = await s.limitOnA()
  const { onward } = s.failSignInOnB(turnItemId, cutId)
  let entered!: () => void
  const inQueue = new Promise<void>((resolve) => {
    entered = resolve
  })
  let release!: () => void
  s.gateSelect(async () => {
    entered()
    await new Promise<void>((resolve) => {
      release = resolve
    })
  })

  const result = s.run(onward, NOW + 2_000)
  await inQueue
  expect(s.queue.idle()).toBe(false)
  const picked = s.queue.person(async () => {
    s.update({
      activeCodexManagedAccountId: 'c',
      activeCodexManagedAccountIdsByRuntime: { host: 'c', wsl: {} }
    })
  })
  release()

  expect(await result).toMatchObject({ reasons: [{ onwardFrom: 'b@example.test' }] })
  await picked
  expect(hostSelectionId('codex', s.settings())).toBe('c')
  expect(automaticAccountSwitchAfter(s.settings(), 'codex')).toBeGreaterThan(0)
  expect(s.settings().automaticAccountSwitchHandledCuts?.codex).toContain(
    automaticSwitchStopMarker(cutId)
  )
})

/** A cached usage reading that saw a signed out after it last signed in. */
const signedOutOnA: ManagedSwitchDeps['rateLimits'] = {
  cachedAccountUsage: () =>
    indexAccountUsageObservations<ProviderRateLimits>(null, [
      {
        accountId: 'a',
        rateLimits: {
          provider: 'codex',
          updatedAt: NOW,
          status: 'error',
          error: 'signed out',
          session: null,
          weekly: null,
          usageMetadata: {
            readingAccount: { accountId: 'a', runtime: 'host', wslDistro: null },
            signedOutAt: NOW - 1_000
          }
        }
      }
    ])
}

it('login guard: a cached sign-out on the limited origin vetoes the return without reading its login', async () => {
  const s = makeScenario()
  const { turnItemId, cutId } = await s.limitOnA()
  const { onward } = s.failSignInOnB(turnItemId, cutId)
  s.cacheUsage(signedOutOnA)
  vi.mocked(readFile).mockClear()

  expect(await s.run(onward, NOW + 2_000)).toMatchObject({
    reasons: [{ reason: 'all-cooling-down', onwardFrom: 'b@example.test' }]
  })
  expect(hostSelectionId('codex', s.settings())).toBe('b')
  expect(s.authReadsOf('a')).toBe(0)
})

it('login guard: another account cooling down does not open the return for an origin rejected otherwise', async () => {
  const s = makeScenario()
  s.update({
    codexManagedAccounts: s.settings().codexManagedAccounts.map((a) => ({
      ...a,
      signedOutAt: undefined
    }))
  })
  const { turnItemId, cutId } = await s.limitOnA()
  const { onward } = s.failSignInOnB(turnItemId, cutId)
  const cCooldown = encodeAccountCooldownKey('codex', { kind: 'managed', id: 'c' })!
  s.update({ accountCooldowns: { codex: { [cCooldown]: RESET } } })
  writeFileSync(join(s.homeOf('a').path, 'auth.json'), codexAuth('x@example.test', 'x'))
  vi.mocked(readFile).mockClear()
  // Only c is cooling down and still signed in; a's own limit mark is gone.
  expect(s.settings().accountCooldowns?.codex).toEqual({ [cCooldown]: RESET })
  expect(s.settings().codexManagedAccounts.find((a) => a.id === 'c')?.signedOutAt).toBeUndefined()

  const result = await s.run(onward, NOW + 2_000)
  expect(result).toMatchObject({
    reasons: [{ reason: 'all-cooling-down', onwardFrom: 'b@example.test' }]
  })
  expect(result).not.toHaveProperty('movedTo')
  expect(hostSelectionId('codex', s.settings())).toBe('b')
  expect(s.authReadsOf('a')).toBe(1)
})

it('releases the cut at the original deadline when a committed return is still publishing', async () => {
  const s = makeScenario()
  const { turnItemId, cutId } = await s.limitOnA()
  const { onward } = s.failSignInOnB(turnItemId, cutId)
  let entered!: () => void
  const publishing = new Promise<void>((resolve) => {
    entered = resolve
  })
  s.afterSelect(async () => {
    entered()
    await new Promise<never>(() => {})
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

  let settled = false
  const result = s.run(onward, NOW + 2_000).finally(() => {
    settled = true
  })
  await publishing
  expect(hostSelectionId('codex', s.settings())).toBe('a')
  await vi.advanceTimersByTimeAsync(SWITCH_LOCAL_OP_TIMEOUT_MS - 1)
  expect(settled).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(settled).toBe(true)
  expect(await result).toBeUndefined()
  expect(hostSelectionId('codex', s.settings())).toBe('a')
})

it('login guard: a cached sign-out that lands between the login check and the commit stops the return', async () => {
  const s = makeScenario()
  const { turnItemId, cutId } = await s.limitOnA()
  const { onward } = s.failSignInOnB(turnItemId, cutId)
  s.gateSelect(async () => {
    s.cacheUsage(signedOutOnA)
  })
  vi.mocked(readFile).mockClear()
  const selectsBefore = s.selects()

  expect(await s.run(onward, NOW + 2_000)).toMatchObject({
    reasons: [{ reason: 'all-cooling-down', onwardFrom: 'b@example.test' }]
  })
  expect(s.selects()).toBe(selectsBefore + 1)
  expect(hostSelectionId('codex', s.settings())).toBe('b')
  expect(s.authReadsOf('a')).toBe(1)
})

it('releases the cut at the original deadline when admission to the cut comes later, and the late admission selects nothing', async () => {
  const s = makeScenario()
  const { turnItemId, cutId } = await s.limitOnA()
  const { onward } = s.failSignInOnB(turnItemId, cutId)
  const selectsBefore = s.selects()
  let queued!: () => void
  const waiting = new Promise<void>((resolve) => {
    queued = resolve
  })
  let admit!: () => void
  s.gateAdmission(async () => {
    queued()
    await new Promise<void>((resolve) => {
      admit = resolve
    })
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

  let settled = false
  const result = s.run(onward, NOW + 2_000).finally(() => {
    settled = true
  })
  await waiting
  await vi.advanceTimersByTimeAsync(SWITCH_LOCAL_OP_TIMEOUT_MS - 1)
  expect(settled).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(settled).toBe(true)
  expect(await result).toBeUndefined()

  admit()
  await expect(s.admission()).rejects.toThrow()
  expect(s.selects()).toBe(selectsBefore)
  expect(hostSelectionId('codex', s.settings())).toBe('b')
  expect(s.settings().automaticAccountSwitchHandledCuts?.codex).toContain(
    automaticSwitchStopMarker(cutId)
  )
})
