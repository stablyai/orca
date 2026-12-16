import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  agentSessionAccountHome,
  type AgentSessionAccountHome,
  type AgentSessionLaunchedAccount
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { cutCooldownResetAt } from '../../../shared/settings/host-owned-settings'
import { antigravityBillingAccountId } from '../../antigravity/agy-usage-limit-accounts'
import { CLAUDE_STRUCTURED_AGENT } from '../../claude/structured/claude-structured-agent-definition'
import { CODEX_STRUCTURED_AGENT } from '../../codex/structured/launch/codex-structured-agent-definition'
import { codexRunAccount } from '../../codex/structured/launch/codex-structured-launch-resolution'
import { ensureAgentSessionAttachmentClaimTables } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainItem } from '../../native-chat/agent-session-journal/journal-domain-item'
import { runJournalTransaction } from '../../native-chat/agent-session-journal/database/journal-database'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/database/journal-domain-migrations'
import { JournalSqlScope } from '../../native-chat/agent-session-journal/journal-sql-scope'
import { JournalSqlStatusContext } from '../../native-chat/agent-session-journal/journal-sql-status-context'
import { readJournalSqlUsageLimitCut } from '../../native-chat/agent-session-journal/journal-sql-status-cuts'
import { eligibleAccountSwitchCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-switch-eligibility'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import type { StructuredAgentSessionMutationContext } from '../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-context'
import {
  applyAgentSessionOwnerProof,
  type AgentSessionLaunchAccountProof
} from '../../runtime/agent-session/ownership/agent-session-owner-proof'
import { applyAgentSessionRecordCommand } from '../../runtime/agent-session/records/agent-session-record-command'
import Database from '../../sqlite/sync-database'
import { automaticSwitchCutIdentity } from './automatic-account-switch'
import type { AutomaticAccountSwitchSettings } from '../../../shared/settings/host-owned-settings'
import type { AccountSwitchStatePatch } from './automatic-account-switch'
import {
  pruneProviderCooldownMarks,
  recordAgySourceCooldowns,
  recordManagedSourceCooldowns
} from './automatic-switch-source-recording'
import { agyCooldownKey } from '../../antigravity/agy-quota-group'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { agyCutAccount } from './automatic-antigravity-quota-cuts'
import type { AutomaticAccountSwitchCut, AutomaticSwitchAdapter } from './automatic-switch-adapter'
import {
  applyManagedCooldownUpdates,
  clearFallbackCooldownAfterSuccess,
  DEFAULT_ACCOUNT_COOLDOWN_MS
} from '../../../shared/settings/account-fallback-cooldowns'
import { filterManagedSwitchCuts } from './automatic-switch-onward-cuts'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000
const SESSION_ID = 'session-attr-1'
const EPOCH = 'epoch-1'

const CLAUDE_HOME_A = agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/seeded/claude/acct-a')
const CLAUDE_HOME_B = agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, '/seeded/claude/acct-b')
const CODEX_HOME_A = agentSessionAccountHome(CODEX_STRUCTURED_AGENT, '/seeded/codex/acct-a')
const CODEX_HOME_B = agentSessionAccountHome(CODEX_STRUCTURED_AGENT, '/seeded/codex/acct-b')
const AGY_HOME = { variable: 'GEMINI_HOME', path: '/seeded/agy/.gemini' }

function makeRecord(
  provider: 'claude' | 'codex' | 'antigravity',
  accountHome: AgentSessionAccountHome,
  fence: number,
  launchedAccount?: AgentSessionLaunchedAccount
): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal record fixture exercising real record transitions and eligibility checks.
  return {
    sessionId: SESSION_ID,
    provider,
    accountHome,
    providerHandleChain: [{ handle: { nativeId: 'native-1' } }],
    location: { executionHostId: 'local', workspaceId: 'ws-1', wslDistro: null },
    lease: {
      runtimeFence: fence,
      claimStatus: 'reserved',
      handoffStage: 'new-owner-proving',
      reservedSpawnToken: `tok-${fence}`,
      ownerProcess: {
        hostId: 'local',
        pid: 4242,
        processStartTimeMs: NOW,
        spawnToken: `tok-${fence}`
      },
      leaseExpiresAt: NOW + HOUR
    },
    ...(launchedAccount ? { launchedAccount } : {})
  } as unknown as AgentSessionRecord
}

function proveViaCommand(
  record: AgentSessionRecord,
  fence: number,
  launchAccount: AgentSessionLaunchAccountProof
): AgentSessionRecord {
  const prepared: AgentSessionRecord = {
    ...record,
    lease: {
      ...record.lease,
      runtimeFence: fence,
      claimStatus: 'reserved',
      handoffStage: 'new-owner-proving',
      reservedSpawnToken: `tok-${fence}`,
      ownerProcess: {
        hostId: 'local',
        pid: 4242,
        processStartTimeMs: NOW,
        spawnToken: `tok-${fence}`
      }
    }
  }
  const viaCommand = applyAgentSessionRecordCommand(prepared, {
    kind: 'prove',
    args: { sessionId: SESSION_ID, fence, launchAccount, now: NOW },
    leaseTtlMs: HOUR
  }).record
  const viaDirect = applyAgentSessionOwnerProof(
    prepared,
    { sessionId: SESSION_ID, fence, launchAccount, now: NOW },
    HOUR
  )
  expect(viaCommand.launchedAccount).toEqual(viaDirect.launchedAccount)
  return viaCommand
}

function writeRecord(db: Database, record: AgentSessionRecord): void {
  db.prepare(
    `INSERT INTO agent_session_records(session_id, record_json) VALUES(?, ?)
     ON CONFLICT(session_id) DO UPDATE SET record_json = excluded.record_json`
  ).run(record.sessionId, JSON.stringify(record))
}

function writeRootTurn(
  db: Database,
  turnId: string,
  fence: number,
  state: 'running' | 'failed',
  executionOwner?: number
): void {
  const turnIdentity = { provider: 'codex' as const, threadId: 't-1', turnId, ordinal: 0 }
  const turnItemId = agentJournalItemKey(turnIdentity)
  runJournalTransaction(db, () => {
    applyJournalDomainItem(
      db,
      { sessionId: SESSION_ID, epoch: EPOCH },
      {
        kind: 'item',
        identity: turnIdentity,
        body:
          state === 'running'
            ? { kind: 'turn', turnId, state: 'running', startedAt: NOW + 500 }
            : {
                kind: 'turn',
                turnId,
                state: 'completed',
                outcome: 'failure',
                startedAt: NOW + 500,
                completedAt: NOW + 1_000
              },
        options: {
          fence,
          turnScope: { kind: 'thread' },
          ...(executionOwner !== undefined ? { executionOwner } : {}),
          observedAt: NOW + 1_000
        }
      },
      NOW + 1_000
    )
    if (state === 'failed') {
      applyJournalDomainItem(
        db,
        { sessionId: SESSION_ID, epoch: EPOCH },
        {
          kind: 'item',
          identity: { provider: 'codex', threadId: 't-1', turnId: `status-${turnId}`, ordinal: 0 },
          body: {
            kind: 'status',
            ...agentSessionFailureWords(
              agentSessionFailureFact('usageLimitReached', {
                usageLimit: { resetsAt: NOW + HOUR }
              }),
              { surface: 'row' }
            ),
            tone: 'error'
          },
          options: {
            fence,
            turnScope: { kind: 'turn', turnItemId },
            observedAt: NOW + 1_000
          }
        },
        NOW + 1_000
      )
    }
  })
}

function eligibilityDeps(
  record: AgentSessionRecord
): StructuredAgentSessionMutationContext['deps'] {
  const adapter: Partial<AutomaticSwitchAdapter> = { after: () => 0 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub for eligibility boundary.
  return {
    store: {
      hostId: 'local',
      getRecord: (id: string) => (id === record.sessionId ? record : null),
      isSessionTabVisible: () => true,
      isSessionInBackground: () => false
    },
    usageLimitAutoContinue: {
      automaticSwitchAdapters: new Map([[record.provider, adapter]]),
      isWorkspaceAsleep: () => false
    }
  } as unknown as StructuredAgentSessionMutationContext['deps']
}

function pendingForSelected(cut: AutomaticAccountSwitchCut, selected: string | null) {
  return filterManagedSwitchCuts(
    [cut],
    0,
    NOW + 2_000,
    selected,
    2,
    new Set(),
    (c) => automaticSwitchCutIdentity(c.id, c.cut),
    cutCooldownResetAt,
    () => true
  ).pending
}

describe('Cross-provider launch proof and immutable root-turn attribution invariant', () => {
  let dir = ''
  let db: Database

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-launch-attr-'))
    db = new Database(join(dir, 'journal.db'))
    migrateJournalDomainSchema(db)
    ensureAgentSessionAttachmentClaimTables(db)
    db.prepare(
      `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
       VALUES('ws-1', ?, ?, 0, 1)`
    ).run(SESSION_ID, EPOCH)
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it.each([
    {
      label: 'Claude managed',
      provider: 'claude' as const,
      homeA: CLAUDE_HOME_A,
      homeB: CLAUDE_HOME_B,
      proofA: (): AgentSessionLaunchAccountProof => ({
        kind: 'fresh',
        route: 'managed',
        accountHome: CLAUDE_HOME_A,
        accountAcquisition: {
          generation: 'gen-1',
          recipe: { route: 'managed', accountId: 'acct-a', home: CLAUDE_HOME_A.path }
        }
      }),
      proofB: (): AgentSessionLaunchAccountProof => ({
        kind: 'fresh',
        route: 'managed',
        accountHome: CLAUDE_HOME_B,
        accountAcquisition: {
          generation: 'gen-4',
          recipe: { route: 'managed', accountId: 'acct-b', home: CLAUDE_HOME_B.path }
        }
      }),
      reattach1: (): AgentSessionLaunchAccountProof => ({
        kind: 'kept',
        accountAcquisitionGeneration: 'gen-2'
      }),
      reattach2: (): AgentSessionLaunchAccountProof => ({
        kind: 'kept',
        accountAcquisitionGeneration: 'gen-3'
      })
    },
    {
      label: 'Codex solo',
      provider: 'codex' as const,
      homeA: CODEX_HOME_A,
      homeB: CODEX_HOME_B,
      proofA: () =>
        codexRunAccount(
          {
            codexHome: CODEX_HOME_A.path,
            launchAccount: { route: 'managed', accountId: 'acct-a', codexHome: CODEX_HOME_A.path }
          },
          undefined
        ),
      proofB: () =>
        codexRunAccount(
          {
            codexHome: CODEX_HOME_B.path,
            launchAccount: { route: 'managed', accountId: 'acct-b', codexHome: CODEX_HOME_B.path }
          },
          undefined
        ),
      reattach1: () =>
        codexRunAccount(
          {
            codexHome: CODEX_HOME_B.path,
            launchAccount: { route: 'managed', accountId: 'acct-b', codexHome: CODEX_HOME_B.path }
          },
          {
            relay: {
              reattached: true,
              ownServer: true,
              releaseOutput: () => {},
              endedWork: () => undefined,
              openWork: () => undefined
            }
          }
        ),
      reattach2: () =>
        codexRunAccount(
          {
            codexHome: CODEX_HOME_B.path,
            launchAccount: { route: 'managed', accountId: 'acct-b', codexHome: CODEX_HOME_B.path }
          },
          {
            relay: {
              reattached: false,
              rebuilt: true,
              ownServer: false,
              releaseOutput: () => {},
              endedWork: () => undefined,
              openWork: () => undefined
            }
          }
        )
    },
    {
      label: 'Codex pooled',
      provider: 'codex' as const,
      homeA: CODEX_HOME_A,
      homeB: CODEX_HOME_B,
      proofA: () =>
        codexRunAccount(
          {
            codexHome: CODEX_HOME_B.path,
            launchAccount: { route: 'unknown', codexHome: CODEX_HOME_B.path }
          },
          {
            launchAccount: { route: 'managed', accountId: 'acct-a', codexHome: CODEX_HOME_A.path }
          }
        ),
      proofB: () =>
        codexRunAccount(
          { codexHome: CODEX_HOME_B.path },
          {
            launchAccount: { route: 'managed', accountId: 'acct-b', codexHome: CODEX_HOME_B.path }
          }
        ),
      reattach1: () =>
        codexRunAccount(
          { codexHome: CODEX_HOME_B.path },
          {
            relay: {
              reattached: false,
              rebuilt: true,
              ownServer: false,
              releaseOutput: () => {},
              endedWork: () => undefined,
              openWork: () => undefined
            }
          }
        ),
      reattach2: () =>
        codexRunAccount(
          { codexHome: CODEX_HOME_B.path },
          {
            relay: {
              reattached: true,
              ownServer: false,
              releaseOutput: () => {},
              endedWork: () => undefined,
              openWork: () => undefined
            }
          }
        )
    },
    {
      label: 'Antigravity saved account',
      provider: 'antigravity' as const,
      homeA: AGY_HOME,
      homeB: AGY_HOME,
      proofA: (): AgentSessionLaunchAccountProof => ({
        kind: 'fresh',
        route: 'managed',
        accountHome: AGY_HOME,
        accountId: antigravityBillingAccountId(undefined, 'acct-a', true)
      }),
      proofB: (): AgentSessionLaunchAccountProof => ({
        kind: 'fresh',
        route: 'managed',
        accountHome: AGY_HOME,
        accountId: antigravityBillingAccountId(undefined, 'acct-b', true)
      }),
      reattach1: (): AgentSessionLaunchAccountProof => ({ kind: 'kept' }),
      reattach2: (): AgentSessionLaunchAccountProof => ({ kind: 'kept' })
    }
  ])(
    '$label: keeps A across double reattach and fresh B resume, never charging B',
    ({ provider, homeA, proofA, proofB, reattach1, reattach2 }) => {
      // 1. Start on A (fence 1), begin root turn-1.
      let record = proveViaCommand(makeRecord(provider, homeA, 1), 1, proofA())
      writeRecord(db, record)
      writeRootTurn(db, 'turn-1', 1, 'running')

      // 2. Host selection changes to B, reattach twice (fences 2 & 3) and settle turn-1 failure.
      record = proveViaCommand(record, 2, reattach1())
      record = proveViaCommand(record, 3, reattach2())
      writeRecord(db, record)
      writeRootTurn(db, 'turn-1', 3, 'failed', 3)

      // 3. Reload from SQLite and assert A remains the sole source.
      const cut1 = readJournalSqlUsageLimitCut(
        new JournalSqlStatusContext(new JournalSqlScope(db, SESSION_ID, EPOCH))
      )
      expect(cut1?.launchAccount).toEqual({
        fence: 1,
        accountHome: homeA,
        route: 'managed',
        accountId: 'acct-a'
      })
      const eligible1 = eligibleAccountSwitchCut(
        eligibilityDeps(record),
        SESSION_ID,
        cut1!,
        true,
        () => false
      )
      expect(eligible1?.sourceProof).toEqual({ kind: 'managed', accountId: 'acct-a' })
      if (provider === 'antigravity') {
        expect(agyCutAccount(eligible1!)).toBe('acct-a')
      } else {
        expect(pendingForSelected(eligible1!, 'acct-b')).toEqual([])
        expect(pendingForSelected(eligible1!, 'acct-a')).toHaveLength(1)
      }

      // 4. True fresh B resume on fence 4: old turn-1 stays pinned to A, new turn-2 is pinned to B.
      record = proveViaCommand(record, 4, proofB())
      writeRecord(db, record)
      expect(record.launchedAccount?.accountId).toBe('acct-b')

      // Old turn-1 still reports A (and is NOT treated as an unknown-account relaunch) even after record.launchedAccount moved to B.
      const reloadedOldCut = readJournalSqlUsageLimitCut(
        new JournalSqlStatusContext(new JournalSqlScope(db, SESSION_ID, EPOCH))
      )
      expect(reloadedOldCut?.launchAccount?.accountId).toBe('acct-a')
      expect(
        usageLimitCutLaunch(
          record.launchedAccount,
          reloadedOldCut?.fence,
          reloadedOldCut?.launchAccount
        ).relaunched
      ).toBe(false)

      // New turn-2 on fence 4 is attributed to B.
      writeRootTurn(db, 'turn-2', 4, 'running')
      writeRootTurn(db, 'turn-2', 4, 'failed', 4)
      const cut2 = readJournalSqlUsageLimitCut(
        new JournalSqlStatusContext(new JournalSqlScope(db, SESSION_ID, EPOCH))
      )
      expect(cut2?.launchAccount?.accountId).toBe('acct-b')
    }
  )

  it('handles legacy routing, explicit system, unknown, and stale fences without guessing charges', () => {
    const baseCut = {
      turnItemId: 'codex:turn:legacy-1',
      chain: 0,
      fence: 5,
      resetsAt: NOW + HOUR,
      turnEndedAt: NOW + 1_000
    }

    // Explicit system route: proven system proof.
    const systemRecord = proveViaCommand(makeRecord('claude', CLAUDE_HOME_A, 5), 5, {
      kind: 'fresh',
      route: 'system',
      accountHome: CLAUDE_HOME_A,
      accountAcquisition: {
        generation: 'gen-sys',
        recipe: { route: 'system', home: CLAUDE_HOME_A.path, configDir: null }
      }
    })
    const systemCut = eligibleAccountSwitchCut(
      eligibilityDeps(systemRecord),
      SESSION_ID,
      baseCut,
      true,
      () => false
    )
    expect(systemCut?.sourceProof).toEqual({ kind: 'system' })

    // Legacy exact-fence home (no route field): routes by home, marked legacy (never charges in PR 1).
    const legacyRecord = makeRecord('codex', CODEX_HOME_A, 5, {
      fence: 5,
      accountHome: CODEX_HOME_A
    })
    const legacyCut = eligibleAccountSwitchCut(
      eligibilityDeps(legacyRecord),
      SESSION_ID,
      baseCut,
      true,
      () => false
    )
    expect(legacyCut?.sourceProof).toEqual({ kind: 'legacy' })
    expect(pendingForSelected(legacyCut!, 'acct-a')).toHaveLength(1)

    // Absent legacy launch + matching founding folder: routes by founding folder, never charges.
    const absentLegacyRecord = makeRecord('codex', CODEX_HOME_A, 5, undefined)
    const absentCut = eligibleAccountSwitchCut(
      eligibilityDeps(absentLegacyRecord),
      SESSION_ID,
      baseCut,
      true,
      () => false
    )
    expect(absentCut?.home).toEqual(CODEX_HOME_A)
    expect(absentCut?.sourceProof).toEqual({ kind: 'legacy' })

    // Stale fence (record.launchedAccount has newer fence, no turn snapshot): rejected.
    const staleRecord = makeRecord('codex', CODEX_HOME_A, 9, {
      fence: 9,
      accountHome: CODEX_HOME_B,
      route: 'managed',
      accountId: 'acct-b'
    })
    expect(
      eligibleAccountSwitchCut(eligibilityDeps(staleRecord), SESSION_ID, baseCut, true, () => false)
    ).toBeNull()

    // Antigravity direct/API-key special auth route: tagged unknown, never treated as a saved subscription.
    const agyApiKeyRecord = proveViaCommand(makeRecord('antigravity', AGY_HOME, 5), 5, {
      kind: 'fresh',
      route: 'unknown',
      accountHome: AGY_HOME,
      accountId: antigravityBillingAccountId({ method: 'gemini-api-key' }, undefined, true)
    })
    const agyApiCut = eligibleAccountSwitchCut(
      eligibilityDeps(agyApiKeyRecord),
      SESSION_ID,
      baseCut,
      true,
      () => false
    )
    expect(agyApiCut?.sourceProof).toEqual({ kind: 'unknown' })
    expect(agyCutAccount(agyApiCut!)).toBeUndefined()
  })

  it('records verified source cooldowns independently of selection, backups, and removal pruning', async () => {
    const accounts: CodexManagedAccount[] = [
      {
        id: 'acct-a',
        email: 'a@example.test',
        managedHomePath: CODEX_HOME_A.path,
        createdAt: NOW,
        updatedAt: NOW,
        lastAuthenticatedAt: NOW
      },
      {
        id: 'acct-b',
        email: 'b@example.test',
        managedHomePath: CODEX_HOME_B.path,
        createdAt: NOW,
        updatedAt: NOW,
        lastAuthenticatedAt: NOW
      }
    ]
    let state: AutomaticAccountSwitchSettings = {
      automaticAccountSwitching: true,
      accountCooldowns: {}
    }
    const deps = {
      settings: () => state,
      saveState: (patch: AccountSwitchStatePatch) => {
        state = { ...state, ...patch }
      }
    }
    const cutA: AutomaticAccountSwitchCut = {
      id: 'chat-a',
      home: CODEX_HOME_A,
      sourceProof: { kind: 'managed', accountId: 'acct-a' },
      launchedAccountId: 'acct-a',
      cut: { turnItemId: 't1', chain: 0, fence: 1, resetsAt: NOW + HOUR, turnEndedAt: NOW + 1_000 }
    }
    const cutUnknown: AutomaticAccountSwitchCut = {
      id: 'chat-u',
      home: CODEX_HOME_B,
      sourceProof: { kind: 'unknown' },
      cut: {
        turnItemId: 't2',
        chain: 0,
        fence: 2,
        resetsAt: NOW + 2 * HOUR,
        turnEndedAt: NOW + 1_000
      }
    }
    // A hits limit while B is selected: records A only, never marks B or consumes handled IDs.
    await recordManagedSourceCooldowns(
      'codex',
      [cutA, cutUnknown],
      0,
      NOW + 2_000,
      accounts,
      () => true,
      deps
    )
    expect(state.accountCooldowns?.codex).toEqual({
      'acct-a': NOW + HOUR
    })
    expect(state.automaticAccountSwitchHandledCuts?.codex ?? []).toEqual([])

    // Legacy unique managed home charges its unique owner; duplicate/shared home charges nothing.
    const legacyCut: AutomaticAccountSwitchCut = {
      id: 'chat-leg',
      record: makeRecord('codex', CODEX_HOME_B, 3, { fence: 3, accountHome: CODEX_HOME_B }),
      home: CODEX_HOME_B,
      sourceProof: { kind: 'legacy' },
      cut: { turnItemId: 't3', chain: 0, fence: 3, resetsAt: NOW + HOUR, turnEndedAt: NOW + 1_000 }
    }
    await recordManagedSourceCooldowns(
      'codex',
      [legacyCut],
      0,
      NOW + 2_000,
      accounts,
      () => true,
      deps
    )
    expect(state.accountCooldowns?.codex?.['acct-b']).toBe(NOW + HOUR)

    // Antigravity source recording marks source even off-selection without consuming handled IDs.
    recordAgySourceCooldowns(
      [{ trigger: cutA, source: 'agy-a', group: 'gemini' }],
      0,
      NOW + 2_000,
      new Set(['agy-a']),
      CODEX_HOME_A,
      () => true,
      deps
    )
    expect(state.accountCooldowns?.antigravity?.[agyCooldownKey('agy-a', 'gemini')]).toBe(
      NOW + HOUR
    )

    // Pruning removed account marks preserves system keys and remaining accounts.
    const pruned = pruneProviderCooldownMarks(
      {
        [HOST_SYSTEM_DEFAULT_USAGE_IDS.codex]: NOW + HOUR,
        'acct-a': NOW + HOUR,
        'acct-b': NOW + HOUR
      },
      'codex',
      new Set(['acct-a'])
    )
    expect(pruned).toEqual({
      [HOST_SYSTEM_DEFAULT_USAGE_IDS.codex]: NOW + HOUR,
      'acct-b': NOW + HOUR
    })

    const guessedA: AutomaticAccountSwitchCut = {
      ...cutA,
      cut: { turnItemId: 't-guess', chain: 0, fence: 1, turnEndedAt: NOW + 1_000 }
    }
    const guess = NOW + 1_000 + DEFAULT_ACCOUNT_COOLDOWN_MS
    state = { automaticAccountSwitching: true }
    await recordManagedSourceCooldowns(
      'codex',
      [guessedA, legacyCut],
      0,
      NOW + 2_000,
      accounts,
      () => true,
      deps
    )
    expect(state.accountFallbackCooldowns?.codex).toEqual({ 'acct-a': guess })
    const chained = [1, 5].map((chain) => ({ ...cutA, cut: { ...cutA.cut, chain } }))
    const idOf = (c: AutomaticAccountSwitchCut) => automaticSwitchCutIdentity(c.id, c.cut)
    const pending = filterManagedSwitchCuts(
      chained,
      0,
      NOW + 2_000,
      'acct-a',
      2,
      new Set(),
      idOf,
      cutCooldownResetAt,
      () => true
    ).pending
    expect(pending.map((c) => c.cut.chain)).toEqual([1])
    state = { automaticAccountSwitching: true }
    await recordManagedSourceCooldowns('codex', [guessedA], 0, NOW + 2_000, accounts, () => true, {
      ...deps,
      hasRecoveredAfter: (k, s) => k === 'acct-a' && s < NOW + 1_500
    })
    expect(state.accountCooldowns?.codex).toBeUndefined()

    const g0 = NOW + DEFAULT_ACCOUNT_COOLDOWN_MS
    const marked = applyManagedCooldownUpdates({}, 'codex', {}, { a: g0 }, NOW)!
    expect(clearFallbackCooldownAfterSuccess(marked, 'codex', 'a', NOW - 1)).toBeNull()
    expect(
      clearFallbackCooldownAfterSuccess(marked, 'codex', 'a', NOW + 1)?.accountCooldowns
    ).toEqual({ codex: {} })
    const replaced = applyManagedCooldownUpdates(marked, 'codex', { a: NOW + HOUR }, {}, NOW)!
    expect(replaced.accountFallbackCooldowns).toEqual({ codex: {} })
    expect(applyManagedCooldownUpdates(replaced, 'codex', {}, { a: g0 }, NOW)).toBeNull()
    expect(clearFallbackCooldownAfterSuccess(replaced, 'codex', 'a', NOW + 1)).toBeNull()

    // Regression: another chat recovers acct-a while this loop awaits skipHome
    // for acct-b; the final write must not reinstall the recovered guess.
    let recovered = false
    const recoverDuringSkip = async (path: string) => {
      if (path === CODEX_HOME_B.path) {
        recovered = true
        const cleared = clearFallbackCooldownAfterSuccess(state, 'codex', 'acct-a', NOW + 1_500)
        if (cleared) {
          state = { ...state, ...cleared }
        }
      }
      return false
    }
    const recoveredDeps = {
      ...deps,
      skipHome: recoverDuringSkip,
      hasRecoveredAfter: (k: string, s: number) => recovered && k === 'acct-a' && s < NOW + 1_500
    }
    state = {
      automaticAccountSwitching: true,
      accountCooldowns: { codex: { 'acct-a': guess } },
      accountFallbackCooldowns: { codex: { 'acct-a': guess } }
    }
    await recordManagedSourceCooldowns(
      'codex',
      [guessedA, legacyCut],
      0,
      NOW + 2_000,
      accounts,
      () => true,
      recoveredDeps
    )
    expect(recovered).toBe(true)
    expect(state.accountCooldowns?.codex).toEqual({ 'acct-b': NOW + HOUR })
    expect(state.accountFallbackCooldowns?.codex).toEqual({})

    // An explicit provider reset for the same account is still recorded.
    recovered = false
    state = {
      automaticAccountSwitching: true,
      accountCooldowns: { codex: { 'acct-a': guess } },
      accountFallbackCooldowns: { codex: { 'acct-a': guess } }
    }
    await recordManagedSourceCooldowns(
      'codex',
      [guessedA, cutA, legacyCut],
      0,
      NOW + 2_000,
      accounts,
      () => true,
      recoveredDeps
    )
    expect(state.accountCooldowns?.codex?.['acct-a']).toBe(NOW + HOUR)
    expect(state.accountFallbackCooldowns?.codex?.['acct-a']).toBeUndefined()
  })
})
