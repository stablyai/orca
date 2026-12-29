import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { usageLimitAccountSources } from '../../../runtime/agent-session/installation/usage-limit-account-usage'
import Database from '../../../sqlite/sync-database'
import { JournalSqlScope } from '../../agent-session-journal/chat-reads/journal-sql-scope'
import { runJournalTransaction } from '../../agent-session-journal/database/journal-database'
import { migrateJournalDomainSchema } from '../../agent-session-journal/database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../../agent-session-journal/items/journal-domain-current-item'
import { readJournalSqlUsageLimitCut } from '../../agent-session-journal/journal-sql-status-cuts'
import { JournalSqlStatusContext } from '../../agent-session-journal/status/journal-sql-status-context'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { SESSION } from './testing/structured-agent-session-restart-resume.test-fixture'

it('requires strict Antigravity account match and blocks release on another account or missing launchAccount', async () => {
  const now = 1_800_000_000_000
  const turnEndedAt = now - 600_000
  const updatedAt = now - 30_000
  const weekReset = now + 5 * 24 * 60 * 60_000
  const hostHome = { variable: 'GEMINI_HOME' as const, path: '/tmp/user/.gemini' }
  const recoveredReading = (accountId: string): ProviderRateLimits => ({
    provider: 'antigravity',
    session: null,
    weekly: {
      usedPercent: 10,
      windowMinutes: 10_080,
      resetsAt: weekReset,
      resetDescription: null
    },
    buckets: [
      {
        id: 'gemini-weekly',
        name: 'Gemini · weekly',
        group: 'Gemini',
        usedPercent: 10,
        windowMinutes: 10_080,
        resetsAt: weekReset,
        resetDescription: null
      }
    ],
    updatedAt,
    status: 'ok',
    error: null,
    usageMetadata: { account: { id: accountId, email: `${accountId}@example.com` } }
  })

  const runCase = async (opts: {
    hitAccountId?: string
    selectedAccountId: string
    openWork: boolean
  }) => {
    const requested: string[] = []
    const readingSource = {
      home: 'antigravity:host',
      provenance: `g:1:host:account:${opts.selectedAccountId}`
    }
    const limits = recoveredReading(opts.selectedAccountId)
    const settings = {}
    const sources = usageLimitAccountSources({
      rateLimits: () => ({
        usageReadingAccount: (provider) => (provider === 'antigravity' ? readingSource : null),
        usageReading: (provider) => (provider === 'antigravity' ? limits : null),
        requestUsageReading: (provider) => {
          requested.push(provider)
          return true
        }
      }),
      settings: () => settings,
      shellEnvironment: async () => ({}),
      shellEnvironmentRevision: () => 1,
      claudeLaunchEnv: () => ({}),
      antigravitySelection: () => opts.selectedAccountId
    })
    const launchedAccount = opts.hitAccountId
      ? {
          fence: 1,
          accountHome: hostHome,
          route: 'managed' as const,
          accountId: opts.hitAccountId
        }
      : undefined
    const rec = agentSessionRecordFixture({
      sessionId: SESSION,
      provider: 'antigravity',
      accountHome: hostHome,
      options: { model: 'gemini-4-neon' },
      ...(launchedAccount ? { launchedAccount } : {})
    })
    const cut = {
      turnItemId: 'turn-1',
      turnEndedAt,
      resetsAt: weekReset,
      fence: 1,
      ...(launchedAccount ? { launchAccount: launchedAccount } : {}),
      launchModel: 'gemini-4-neon'
    }
    const holds = new UsageLimitAccountHolds(async () => opts.openWork)
    await holds.attribute(
      SESSION,
      {
        store: { getRecord: () => rec },
        launchAccountHome: async () => hostHome,
        usageLimitAutoContinue: {
          isEnabled: () => true,
          subscribe: () => () => {},
          isWorkspaceAsleep: () => false,
          launchAccountId: () => opts.selectedAccountId,
          ...sources
        }
      },
      cut,
      now
    )
    const verdict = holds.verdict(SESSION, { ...cut, chain: 0 }, now)
    const readiness = holds.readiness(SESSION, { ...cut, chain: 0 }, now)
    const readinessAtReset = holds.readiness(SESSION, { ...cut, chain: 0 }, weekReset + 20_000)
    return { verdict, readiness, readinessAtReset, requested }
  }

  // Account A stopped with open background work, Account B selected: B's reading must NOT release A.
  const wrongAccount = await runCase({
    hitAccountId: 'acct-a',
    selectedAccountId: 'acct-b',
    openWork: true
  })
  expect(wrongAccount.verdict.resetsAt).toBe(weekReset)
  expect(wrongAccount.readiness).toBe('reading_spent')
  expect(wrongAccount.readinessAtReset).toBe('ready')
  expect(wrongAccount.requested).toEqual([])

  // Missing launchAccount: selected account's reading must NOT release early.
  const missingLaunchAccount = await runCase({
    hitAccountId: undefined,
    selectedAccountId: 'acct-b',
    openWork: false
  })
  expect(missingLaunchAccount.verdict.resetsAt).toBe(weekReset)
  expect(missingLaunchAccount.readiness).toBe('reading_spent')
  expect(missingLaunchAccount.readinessAtReset).toBe('ready')
  expect(missingLaunchAccount.requested).toEqual([])

  // Matching launchAccount: Account A's own recovered reading releases early.
  const matchingAccount = await runCase({
    hitAccountId: 'acct-a',
    selectedAccountId: 'acct-a',
    openWork: false
  })
  expect(matchingAccount.verdict).toMatchObject({ resetsAt: updatedAt, early: 'unnamed' })
  expect(matchingAccount.readiness).toBe('ready')
  expect(matchingAccount.requested).toEqual([])
})

it('checks Antigravity recovery against the stopped turn launchModel even after switching the chat model', async () => {
  const now = 1_800_000_000_000
  const turnEndedAt = now - 600_000
  const updatedAt = now - 30_000
  const weekReset = now + 5 * 24 * 60 * 60_000
  const hostHome = { variable: 'GEMINI_HOME' as const, path: '/tmp/user/.gemini' }
  const launchedAccount = {
    fence: 1,
    accountHome: hostHome,
    route: 'managed' as const,
    accountId: 'acct-a'
  }
  const readingSource = { home: 'antigravity:host', provenance: 'g:1:host:account:acct-a' }
  // 3P weekly is completely recovered (10%), while Gemini weekly is still exhausted (100%).
  const limits: ProviderRateLimits = {
    provider: 'antigravity',
    session: null,
    weekly: null,
    buckets: [
      {
        id: 'gemini-weekly',
        name: 'Gemini · weekly',
        group: 'Gemini',
        usedPercent: 100,
        windowMinutes: 10_080,
        resetsAt: weekReset,
        resetDescription: null
      },
      {
        id: '3p-weekly',
        name: 'Claude / GPT · weekly',
        group: 'Claude / GPT',
        usedPercent: 10,
        windowMinutes: 10_080,
        resetsAt: weekReset,
        resetDescription: null
      }
    ],
    updatedAt,
    status: 'ok',
    error: null,
    usageMetadata: { account: { id: 'acct-a', email: 'a@example.com' } }
  }
  const settings = {}
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: (provider) => (provider === 'antigravity' ? readingSource : null),
      usageReading: (provider) => (provider === 'antigravity' ? limits : null),
      requestUsageReading: () => true
    }),
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({}),
    antigravitySelection: () => 'acct-a'
  })

  // Chat was subsequently switched to a 3P model in both record.options and resumeCursor.
  const switchedRecord = agentSessionRecordFixture({
    sessionId: SESSION,
    provider: 'antigravity',
    accountHome: hostHome,
    launchedAccount,
    options: { model: 'claude-sonnet-4-6' },
    providerHandleChain: [
      {
        linkId: 'link-1',
        handle: {
          transport: 'acp',
          agent: 'antigravity',
          nativeId: 'conv-1',
          resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: 'claude-sonnet-4-6' })
        },
        origin: 'created',
        mintedAtFence: 1,
        observedAt: turnEndedAt
      }
    ]
  })

  const runWithTurnModel = async (launchModel: string | undefined) => {
    const cut = {
      turnItemId: 'turn-1',
      turnEndedAt,
      resetsAt: weekReset,
      fence: 1,
      launchAccount: launchedAccount,
      ...(launchModel ? { launchModel } : {})
    }
    const holds = new UsageLimitAccountHolds()
    await holds.attribute(
      SESSION,
      {
        store: { getRecord: () => switchedRecord },
        launchAccountHome: async () => hostHome,
        usageLimitAutoContinue: {
          isEnabled: () => true,
          subscribe: () => () => {},
          isWorkspaceAsleep: () => false,
          launchAccountId: () => 'acct-a',
          ...sources
        }
      },
      cut,
      now
    )
    return holds.verdict(SESSION, { ...cut, chain: 0 }, now)
  }

  // Turn started on Gemini: switching the chat to Claude must still check Gemini (stays held).
  expect((await runWithTurnModel('gemini-4-neon')).resetsAt).toBe(weekReset)

  // Legacy persisted turn with no saved launchModel falls back safely to waiting for reset date.
  expect((await runWithTurnModel(undefined)).resetsAt).toBe(weekReset)

  // Turn that actually started on a 3P model recovers when 3P weekly is 10%.
  expect(await runWithTurnModel('claude-sonnet-4-6')).toMatchObject({
    resetsAt: updatedAt,
    early: 'unnamed'
  })
})

it('pins concrete launchModel on root turn start (including default model) and keeps it immutable after chat model changes', () => {
  const at = 1_800_000_000_000
  const reset = at + 3_600_000
  const hostHome = { variable: 'GEMINI_HOME' as const, path: '/tmp/user/.gemini' }
  const launchedAccount = {
    fence: 1,
    accountHome: hostHome,
    route: 'managed' as const,
    accountId: 'acct-a'
  }

  const runJournalCase = (
    initialRecord: ReturnType<typeof agentSessionRecordFixture>,
    explicitLaunchModel?: string
  ) => {
    const db = new Database(':memory:')
    const target = { sessionId: SESSION, epoch: 'epoch-1' }
    try {
      migrateJournalDomainSchema(db)
      db.prepare(`INSERT INTO agent_session_records(session_id,record_json) VALUES(?,?)`).run(
        SESSION,
        JSON.stringify(initialRecord)
      )
      db.prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
         VALUES(?,'workspace',?,2,1)`
      ).run(SESSION, target.epoch)

      // 1. Root turn starts (first insert pins launch_account_json and launch_model).
      const runningTurn = {
        itemId: 'turn-1',
        sequence: 1,
        revision: 1,
        observedAt: at,
        turnScope: { kind: 'thread' as const },
        body: { kind: 'turn' as const, turnId: 't1', state: 'running' as const, startedAt: at }
      }
      runJournalTransaction(db, () => {
        writeJournalDomainCurrentItem(db, target, {
          item: runningTurn,
          hidden: false,
          ownerFence: 1,
          ...(explicitLaunchModel ? { launchModel: explicitLaunchModel } : {})
        })
      })

      // 2. Chat switches model to a different group before/after the turn stops.
      const mutatedRecord = {
        ...initialRecord,
        options: { model: 'claude-sonnet-4-6' },
        providerHandleChain: [
          {
            linkId: 'link-1',
            handle: {
              transport: 'acp' as const,
              agent: 'antigravity' as const,
              nativeId: 'conv-1',
              resumeCursor: JSON.stringify({
                v: 1,
                auth: 'agy-login',
                model: 'claude-sonnet-4-6'
              })
            },
            origin: 'created' as const,
            mintedAtFence: 1,
            observedAt: at + 1_000
          }
        ]
      }
      db.prepare(`UPDATE agent_session_records SET record_json=? WHERE session_id=?`).run(
        JSON.stringify(mutatedRecord),
        SESSION
      )

      // 3. Turn fails with usage limit (revision 2 must NOT overwrite pinned launch_model).
      const failedTurn = {
        ...runningTurn,
        revision: 2,
        body: {
          kind: 'turn' as const,
          turnId: 't1',
          state: 'completed' as const,
          outcome: 'failure' as const,
          startedAt: at,
          completedAt: at + 5_000
        }
      }
      runJournalTransaction(db, () => {
        writeJournalDomainCurrentItem(db, target, {
          item: failedTurn,
          previous: { item: runningTurn, ordinal: 1, hidden: false },
          hidden: false,
          ownerFence: 1
        })
        writeJournalDomainCurrentItem(db, target, {
          item: {
            itemId: 'notice-1',
            sequence: 2,
            revision: 1,
            observedAt: at + 5_000,
            turnScope: { kind: 'turn', turnItemId: 'turn-1' },
            body: {
              kind: 'status',
              tone: 'warning',
              ...agentSessionFailureWords(
                agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: reset } }),
                { agentName: 'Antigravity', surface: 'row' }
              )
            }
          },
          hidden: false,
          ownerFence: 1
        })
      })

      const state = new JournalSqlStatusContext(new JournalSqlScope(db, SESSION, target.epoch))
      return readJournalSqlUsageLimitCut(state)
    } finally {
      db.close()
    }
  }

  // Case A: Default model (record.options has no model, concrete model is in resumeCursor).
  const defaultModelCut = runJournalCase(
    agentSessionRecordFixture({
      sessionId: SESSION,
      provider: 'antigravity',
      accountHome: hostHome,
      launchedAccount,
      providerHandleChain: [
        {
          linkId: 'link-1',
          handle: {
            transport: 'acp',
            agent: 'antigravity',
            nativeId: 'conv-1',
            resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: 'gemini-4-neon' })
          },
          origin: 'created',
          mintedAtFence: 1,
          observedAt: at
        }
      ]
    })
  )
  expect(defaultModelCut).toMatchObject({
    turnItemId: 'turn-1',
    launchAccount: launchedAccount,
    launchModel: 'gemini-4-neon'
  })

  // Case B: Explicitly picked model.
  const explicitModelCut = runJournalCase(
    agentSessionRecordFixture({
      sessionId: SESSION,
      provider: 'antigravity',
      accountHome: hostHome,
      launchedAccount,
      options: { model: 'gemini-2.5-pro' },
      providerHandleChain: [
        {
          linkId: 'link-1',
          handle: {
            transport: 'acp',
            agent: 'antigravity',
            nativeId: 'conv-1',
            resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: 'gemini-2.5-pro' })
          },
          origin: 'created',
          mintedAtFence: 1,
          observedAt: at
        }
      ]
    })
  )
  expect(explicitModelCut).toMatchObject({
    turnItemId: 'turn-1',
    launchAccount: launchedAccount,
    launchModel: 'gemini-2.5-pro'
  })

  // Case C: Model switched from Gemini to Claude, but cursor persistence failed (cursor still holds Gemini).
  // Root-turn insert must prefer the newer option model rather than pinning the stale cursor model.
  const failedCursorOptionModelCut = runJournalCase(
    agentSessionRecordFixture({
      sessionId: SESSION,
      provider: 'antigravity',
      accountHome: hostHome,
      launchedAccount,
      options: { model: 'claude-sonnet-4-6' },
      providerHandleChain: [
        {
          linkId: 'link-1',
          handle: {
            transport: 'acp',
            agent: 'antigravity',
            nativeId: 'conv-1',
            resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: 'gemini-4-neon' })
          },
          origin: 'created',
          mintedAtFence: 1,
          observedAt: at
        }
      ]
    })
  )
  expect(failedCursorOptionModelCut).toMatchObject({
    turnItemId: 'turn-1',
    launchAccount: launchedAccount,
    launchModel: 'claude-sonnet-4-6'
  })

  // Case D: Confirmed execution model carried into root-turn insert overrides a stale persisted cursor
  // even when record.options.model is absent.
  const failedCursorExplicitExecutionCut = runJournalCase(
    agentSessionRecordFixture({
      sessionId: SESSION,
      provider: 'antigravity',
      accountHome: hostHome,
      launchedAccount,
      providerHandleChain: [
        {
          linkId: 'link-1',
          handle: {
            transport: 'acp',
            agent: 'antigravity',
            nativeId: 'conv-1',
            resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: 'gemini-4-neon' })
          },
          origin: 'created',
          mintedAtFence: 1,
          observedAt: at
        }
      ]
    }),
    'claude-sonnet-4-6'
  )
  expect(failedCursorExplicitExecutionCut).toMatchObject({
    turnItemId: 'turn-1',
    launchAccount: launchedAccount,
    launchModel: 'claude-sonnet-4-6'
  })
})
