import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { ensureAgentSessionAttachmentClaimTables } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainItem } from '../../native-chat/agent-session-journal/journal-domain-item'
import { insertJournalDomainImportedSubmission } from '../../native-chat/agent-session-journal/journal-domain-import-submissions'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/journal-domain-schema'
import { JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL } from '../../native-chat/agent-session-journal/database/journal-submission-window-indexes'
import { JournalSqlScope } from '../../native-chat/agent-session-journal/journal-sql-scope'
import { JournalSqlStatusContext } from '../../native-chat/agent-session-journal/journal-sql-status-context'
import {
  CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS,
  usageLimitContinueMessageId,
  usageLimitContinueTag
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { readJournalSqlUsageLimitCutBounded } from '../../native-chat/agent-session-journal/journal-sql-status-cuts'
import { createPassBotAutomationIndex } from './workspace-cleanup-bot-automation-index'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import type * as WorkspaceCleanupScanModule from '../../ipc/workspace-cleanup/workspace-cleanup-scan'

let scanWorkspaceCleanupOverride:
  | (typeof WorkspaceCleanupScanModule)['scanWorkspaceCleanup']
  | null = null
vi.mock('../../ipc/workspace-cleanup/workspace-cleanup-scan', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceCleanupScanModule>()
  return {
    ...actual,
    scanWorkspaceCleanup: (
      ...args: Parameters<(typeof WorkspaceCleanupScanModule)['scanWorkspaceCleanup']>
    ) =>
      scanWorkspaceCleanupOverride
        ? scanWorkspaceCleanupOverride(...args)
        : actual.scanWorkspaceCleanup(...args)
  }
})

const NOW = 1_800_000_000_000
const OLD_ACTIVITY = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const openDbs: { close?: () => void }[] = []

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()!.close?.()
  }
})

describe('bot worktree cleanup SQLite and automation-index N/10N bounds', () => {
  it('keeps SQLite usage-limit queries O(1) indexed without temp B-tree or scans across N=1k and 10N=10k rows', () => {
    const runScenario = (opts: {
      commandTurnCount: number
      precedingHistoryCount?: number
      prevExtraStatuses?: number
      contExtraStatuses?: number
      subagentTurnCount?: number
      unknownSubmissions?: number
    }) => {
      const {
        commandTurnCount,
        precedingHistoryCount = 0,
        prevExtraStatuses = 0,
        contExtraStatuses = 0,
        subagentTurnCount = 0,
        unknownSubmissions = 0
      } = opts
      const db = new Database(':memory:')
      openDbs.push({ close: () => db.close() })
      const target = { sessionId: 'chat-cont', epoch: 'epoch-1' }
      migrateJournalDomainSchema(db)
      ensureAgentSessionAttachmentClaimTables(db)
      db.prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
         VALUES(?,?,?,0,1)`
      ).run(target.sessionId, 'ws-1', target.epoch)

      const append = (
        id: string,
        body: Parameters<typeof applyJournalDomainItem>[2]['body'],
        at: number,
        turnItemId?: string
      ) =>
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity: { provider: 'orca', clientMessageId: id },
            body,
            options: {
              fence: 1,
              turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' }
            }
          },
          at
        )
      const appendTurn = (
        id: string,
        outcome: 'success' | 'failure',
        at: number,
        userItemId?: string
      ) =>
        append(
          id,
          {
            kind: 'turn',
            turnId: id,
            ...(userItemId ? { userItemId } : {}),
            state: 'completed',
            outcome,
            startedAt: at - 1,
            completedAt: at
          },
          at
        )
      const appendLimit = (id: string, resetsAt: number, at: number, turnItemId: string) =>
        append(
          id,
          {
            kind: 'status',
            ...agentSessionFailureWords(
              agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } }),
              { surface: 'row' }
            )
          },
          at,
          turnItemId
        )

      const key = (clientMessageId: string) =>
        agentJournalItemKey({ provider: 'orca', clientMessageId })
      const prevTurnItemId = key('turn-prev')
      const prevResetsAt = NOW + 60_000
      const contMessageId = usageLimitContinueMessageId(
        NOW + 90_000,
        usageLimitContinueTag({ turnItemId: prevTurnItemId, resetsAt: prevResetsAt }),
        '0123456789abcdef'
      )
      const contTurnItemId = key('turn-cont')

      db.exec('BEGIN IMMEDIATE')
      // Seed unrelated older history before the usage-limit turns (proves no visible_position prefix scan).
      for (let i = 0; i < precedingHistoryCount; i++) {
        append(
          `old-status-${i}`,
          { kind: 'status', tone: 'info', text: `older ${i}` },
          NOW + i,
          'turn-ancient'
        )
      }
      const insertSub = (
        msgId: string,
        origin: 'client' | 'host',
        dispatchState: 'unknown' | 'accepted',
        index: number,
        ordinal: number,
        at: number
      ) =>
        insertJournalDomainImportedSubmission(db, target, {
          submission: {
            clientMessageId: msgId,
            origin,
            payloadFingerprint: `fp-${msgId}`,
            providerItemId: null,
            reason: null,
            submittedAt: at,
            resolvedAt: dispatchState === 'accepted' ? at : null,
            fence: 1,
            dispatchState,
            ...(dispatchState === 'accepted' ? { acceptedSequence: 1 } : {})
          },
          sequence: 1,
          index,
          ordinal,
          candidate: false,
          admittedPersonal: false,
          echoObserved: dispatchState === 'accepted',
          handover: null,
          handoverPlace: null,
          rejection: null,
          presentationMember: false,
          normalizedHandOff: false,
          carries: [],
          admission: {
            body: null,
            providerHandle: null,
            fence: 1,
            scope: null,
            familyId: msgId,
            origin,
            sourceKind: null,
            options: null
          }
        })
      // Seed unrelated unrecovered unknown submissions (proves pending check uses journal_submission_sending).
      for (let i = 0; i < unknownSubmissions; i++) {
        insertSub(`unk-${i}`, 'client', 'unknown', i, i + 10, NOW + i)
      }
      appendTurn('turn-prev', 'failure', NOW + 20_000)
      for (let i = 0; i < prevExtraStatuses; i++) {
        append(
          `prev-status-${i}`,
          { kind: 'status', tone: 'info', text: `prev status ${i}` },
          NOW + 21_000 + i,
          prevTurnItemId
        )
      }
      appendLimit('turn-prev-limit', prevResetsAt, NOW + 40_000 + prevExtraStatuses, prevTurnItemId)
      for (let i = 0; i < commandTurnCount; i++) {
        append(
          `cmd-user-${i}`,
          {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: '/status' }],
            command: { name: 'status' }
          },
          NOW + 50_000 + i * 2
        )
        appendTurn(`cmd-turn-${i}`, 'success', NOW + 50_001 + i * 2, key(`cmd-user-${i}`))
      }
      insertSub(contMessageId, 'host', 'accepted', 0, 1, NOW + 90_000)
      append(
        contMessageId,
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Continue' }] },
        NOW + 90_000
      )
      appendTurn('turn-cont', 'failure', NOW + 91_000, agentJournalSubmissionKey(contMessageId))
      for (let i = 0; i < contExtraStatuses; i++) {
        append(
          `cont-status-${i}`,
          { kind: 'status', tone: 'info', text: `cont status ${i}` },
          NOW + 92_000 + i,
          contTurnItemId
        )
      }
      appendLimit(
        'turn-cont-limit',
        NOW + 180_000,
        NOW + 120_000 + contExtraStatuses,
        contTurnItemId
      )
      // Seed non-root subagent turns after the latest root turn (proves journal_items_root_turn_position).
      if (subagentTurnCount > 0) {
        const insSub = db.prepare(
          `INSERT INTO journal_items(
             session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
             hidden,root,turn_item_id,kind,turn_id,payload_json
           ) VALUES(?,?,?,?,1,?,0,1,0,0,?,'turn',?,?)`
        )
        const baseSeq = Number(
          db
            .prepare(`SELECT MAX(sequence) AS m FROM journal_items WHERE session_id=? AND epoch=?`)
            .get(target.sessionId, target.epoch)?.m
        )
        const baseOrd = Number(
          db
            .prepare(`SELECT MAX(ordinal) AS m FROM journal_items WHERE session_id=? AND epoch=?`)
            .get(target.sessionId, target.epoch)?.m
        )
        for (let i = 0; i < subagentTurnCount; i++) {
          insSub.run(
            target.sessionId,
            target.epoch,
            `sub-turn-${i}`,
            baseOrd + i + 1,
            baseSeq + i + 1,
            contTurnItemId,
            `sub-${i}`,
            '{}'
          )
        }
      }
      db.exec('COMMIT')

      // Capture EXPLAIN QUERY PLAN for every SQL query executed during the bounded read.
      const executedPlans: { sql: string; details: string[] }[] = []
      const originalPrepare = db.prepare.bind(db)
      const spyPrepare = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
        if (!sql.trimStart().startsWith('EXPLAIN')) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
          const planRows = originalPrepare(`EXPLAIN QUERY PLAN ${sql}`).all() as {
            detail?: unknown
          }[]
          executedPlans.push({
            sql,
            details: planRows.map((row) => String(row.detail ?? ''))
          })
        }
        return originalPrepare(sql)
      })
      try {
        const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
        const result = readJournalSqlUsageLimitCutBounded(
          new JournalSqlStatusContext(scope),
          CLEANUP_USAGE_LIMIT_MAX_SCAN_ROWS
        )
        return {
          result,
          ...scope.work,
          executedPlans,
          contTurnItemId
        }
      } finally {
        spyPrepare.mockRestore()
      }
    }

    const assertEveryPlanIndexedAndBounded = (
      plans: { sql: string; details: string[] }[],
      requireUsageLimitIndex: boolean
    ) => {
      expect(plans.length).toBeGreaterThan(0)
      for (const { sql, details } of plans) {
        const joined = details.join(' | ')
        expect(joined, `unexpected table scan for: ${sql}`).not.toContain('SCAN ')
        expect(joined, `unexpected temp B-tree for: ${sql}`).not.toContain('USE TEMP B-TREE')
        expect(joined, `unexpected visible_position scan for: ${sql}`).not.toContain(
          'journal_items_visible_position'
        )
        expect(joined, `unexpected stop_turn scan for: ${sql}`).not.toContain(
          'journal_items_stop_turn'
        )
      }
      if (requireUsageLimitIndex) {
        const allDetails = plans.flatMap((p) => p.details).join('\n')
        expect(allDetails).toContain('journal_items_usage_limit_status')
        expect(allDetails).toContain('journal_items_root_turn_position')
        expect(allDetails).toContain('journal_submission_sending')
      }
    }

    // 1. Small chain still resolves exact chain=1.
    const small = runScenario({ commandTurnCount: 2 })
    expect(small.result.bounded).toBe(false)
    expect(small.result.cut).toMatchObject({
      turnItemId: small.contTurnItemId,
      chain: 1,
      resetsAt: NOW + 180_000
    })
    assertEveryPlanIndexedAndBounded(small.executedPlans, true)

    // 2. N=1,000 vs 10N=10,000 unrelated statuses, preceding rows, subagent turns, and unknown sends:
    //    exact chain=1 resolved with IDENTICAL constant SQLite rows/statements and zero scans or temp B-trees.
    const heavyN = runScenario({
      commandTurnCount: 0,
      precedingHistoryCount: 1_000,
      prevExtraStatuses: 1_000,
      contExtraStatuses: 1_000,
      subagentTurnCount: 500,
      unknownSubmissions: 500
    })
    const heavy10N = runScenario({
      commandTurnCount: 0,
      precedingHistoryCount: 10_000,
      prevExtraStatuses: 10_000,
      contExtraStatuses: 10_000,
      subagentTurnCount: 5_000,
      unknownSubmissions: 5_000
    })
    expect(heavyN.result.bounded).toBe(false)
    expect(heavyN.result.cut).toMatchObject({
      turnItemId: heavyN.contTurnItemId,
      chain: 1,
      resetsAt: NOW + 180_000
    })
    expect(heavy10N.result.bounded).toBe(false)
    expect(heavy10N.result.cut).toMatchObject({
      turnItemId: heavy10N.contTurnItemId,
      chain: 1,
      resetsAt: NOW + 180_000
    })
    assertEveryPlanIndexedAndBounded(heavyN.executedPlans, true)
    assertEveryPlanIndexedAndBounded(heavy10N.executedPlans, true)
    expect(heavy10N.rows).toBe(heavyN.rows)
    expect(heavy10N.executedPlans.length).toBe(heavyN.executedPlans.length)
    expect(heavyN.rows).toBeLessThanOrEqual(32)

    // 3. N=250 vs 10N=2,500 command turns between usage-limit turns hit the shared row budget fail-closed.
    const cmdN = runScenario({ commandTurnCount: 250 })
    const cmd10N = runScenario({ commandTurnCount: 2_500 })
    expect(cmdN.result).toEqual({ bounded: true, cut: null })
    expect(cmd10N.result).toEqual({ bounded: true, cut: null })
    assertEveryPlanIndexedAndBounded(cmdN.executedPlans, false)
    assertEveryPlanIndexedAndBounded(cmd10N.executedPlans, false)
    expect(cmd10N.rows).toBe(cmdN.rows)
    expect(cmdN.rows).toBeLessThanOrEqual(200)
    expect(cmd10N.decodedBytes).toBeLessThanOrEqual(cmdN.decodedBytes + 2_048)

    // 4. Verify exact SQLite VM-step constancy at N=1,000 vs 10N=10,000 via sqlite3 `.stats vmstep` on real migrated schema.
    if (spawnSync('sqlite3', ['--version'], { stdio: 'ignore' }).status === 0) {
      const measureVmSteps = (n: number): number[] => {
        const dir = mkdtempSync(join(tmpdir(), 'orca-ul-vmstep-'))
        const dbPath = join(dir, 'journal.db')
        try {
          const fileDb = new Database(dbPath)
          migrateJournalDomainSchema(fileDb)
          const ins = fileDb.prepare(
            `INSERT INTO journal_items(
               session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
               hidden,root,turn_item_id,kind,turn_id,payload_json
             ) VALUES(?,?,?,?,1,?,0,1,0,?,?,?,?,?)`
          )
          fileDb.exec('BEGIN IMMEDIATE')
          let seq = 1
          for (let i = 0; i < n; i++, seq++) {
            ins.run(
              's',
              'e',
              `old-${i}`,
              seq,
              seq,
              1,
              'turn-old',
              'status',
              null,
              '{"body":{"kind":"status"}}'
            )
          }
          const prevSeq = seq++
          ins.run('s', 'e', 'turn-prev', prevSeq, prevSeq, 1, null, 'turn', 't-prev', '{}')
          for (let i = 0; i < n; i++, seq++) {
            ins.run(
              's',
              'e',
              `ps-${i}`,
              seq,
              seq,
              1,
              'turn-prev',
              'status',
              null,
              '{"body":{"kind":"status"}}'
            )
          }
          ins.run(
            's',
            'e',
            'prev-ul',
            seq,
            seq,
            1,
            'turn-prev',
            'status',
            null,
            '{"body":{"kind":"status","failure":{"kind":"usageLimitReached","usageLimit":{"resetsAt":100}}}}'
          )
          seq++
          const contSeq = seq++
          ins.run('s', 'e', 'turn-cont', contSeq, contSeq, 1, null, 'turn', 't-cont', '{}')
          for (let i = 0; i < n; i++, seq++) {
            ins.run(
              's',
              'e',
              `cs-${i}`,
              seq,
              seq,
              1,
              'turn-cont',
              'status',
              null,
              '{"body":{"kind":"status"}}'
            )
          }
          ins.run(
            's',
            'e',
            'cont-ul',
            seq,
            seq,
            1,
            'turn-cont',
            'status',
            null,
            '{"body":{"kind":"status","failure":{"kind":"usageLimitReached","usageLimit":{"resetsAt":200}}}}'
          )
          seq++
          for (let i = 0; i < n; i++, seq++) {
            ins.run('s', 'e', `sub-${i}`, seq, seq, 0, 'turn-cont', 'turn', `sub-${i}`, '{}')
          }
          fileDb.exec('COMMIT')
          fileDb.close()
          const script = [
            '.stats vmstep',
            `SELECT item_id FROM journal_items WHERE session_id='s' AND epoch='e' AND hidden=0 AND root=1 AND kind='status' AND turn_item_id='turn-cont' AND ${JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL} ORDER BY sequence ASC,sequence_index ASC,ordinal ASC LIMIT 1;`,
            `SELECT item_id FROM journal_items WHERE session_id='s' AND epoch='e' AND hidden=0 AND root=1 AND kind='status' AND turn_item_id='turn-prev' AND ${JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL} AND (sequence,sequence_index,ordinal)>(${prevSeq},0,${prevSeq}) AND (sequence,sequence_index,ordinal)<(${contSeq},0,${contSeq}) ORDER BY sequence ASC,sequence_index ASC,ordinal ASC LIMIT 1;`,
            `SELECT item_id,sequence,sequence_index,ordinal FROM journal_items INDEXED BY journal_items_root_turn_position WHERE session_id='s' AND epoch='e' AND hidden=0 AND root=1 AND turn_id IS NOT NULL ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT 1;`
          ].join('\n')
          const output = execFileSync('sqlite3', [dbPath], { input: script, encoding: 'utf8' })
          return [...output.matchAll(/VM-steps:\s*(\d+)/g)].map((m) => Number(m[1]))
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      }
      const vmStepsN = measureVmSteps(1_000)
      const vmSteps10N = measureVmSteps(10_000)
      expect(vmStepsN).toHaveLength(3)
      expect(vmSteps10N).toEqual(vmStepsN)
      for (const steps of vmSteps10N) {
        expect(steps).toBeLessThanOrEqual(100)
      }
    }
  })

  it('builds BotAutomationIndex once across N=75 and 10N=750 removed workspaces with 10k runs and invalidates on automationsChanged', async () => {
    const RETAINED_RUNS = 10_000
    const retainedRuns = Array.from({ length: RETAINED_RUNS }, (_, i) => ({
      id: `run-${i}`,
      automationId: 'auto-bot',
      status: 'completed' as const,
      startedAt: OLD_ACTIVITY - i * 1000,
      finishedAt: OLD_ACTIVITY - i * 1000 + 500
    }))

    const runBatch = async (
      workspaceCount: number,
      withAutomationProvenance: boolean,
      mutateMidBatch?: {
        atIndex: number
        attachExistingAutomationToWorktreeId: string
      }
    ) => {
      const repo: Repo = {
        id: 'repo-1',
        path: '/tmp/repo',
        displayName: 'app',
        badgeColor: '#000',
        addedAt: 0
      }
      const automations: {
        id: string
        name: string
        enabled: boolean
        bot?: boolean
        workspaceMode: 'new_per_run' | 'existing'
        workspaceId?: string
      }[] = [
        {
          id: 'auto-bot',
          name: 'Bot auto',
          enabled: true,
          bot: true,
          workspaceMode: 'new_per_run'
        }
      ]
      const listeners = new Set<(event: { type: string }) => void>()
      let listAutomationsCalls = 0
      let listAutomationRunsCalls = 0
      const metaById = new Map<
        string,
        {
          worktreeId: string
          automationProvenance?: {
            automationId: string
            automationRunId: string
            origin: 'host'
          }
        }
      >()
      const summaryById = new Map<string, ReturnType<typeof makeSummary>>()
      const activityAt = withAutomationProvenance ? OLD_ACTIVITY : NOW - 2 * 24 * 60 * 60 * 1000
      const makeSummary = (idx: number) => {
        const worktreeId = `repo-1::/tmp/wt-${idx}`
        return {
          worktreeId,
          repoId: 'repo-1',
          displayName: `wt-${idx}`,
          branch: `bot/task-${idx}`,
          path: `/tmp/wt-${idx}`,
          isMainWorktree: false,
          isPinned: false,
          isActive: false,
          createdAt: activityAt,
          lastActivityAt: activityAt,
          unverifiableTerminalCount: 0,
          agents: [],
          workspaceLineage: {
            childWorkspaceKey: worktreeWorkspaceKey(worktreeId),
            parentWorkspaceKey: folderWorkspaceKey('bot-home-1'),
            capture: { source: 'bot-worker' }
          }
        }
      }

      for (let i = 0; i < workspaceCount; i++) {
        const summary = makeSummary(i)
        summaryById.set(summary.worktreeId, summary)
        metaById.set(summary.worktreeId, {
          worktreeId: summary.worktreeId,
          ...(withAutomationProvenance
            ? {
                automationProvenance: {
                  automationId: 'auto-bot',
                  automationRunId: `run-${i}`,
                  origin: 'host' as const
                }
              }
            : {})
        })
      }

      const store = partialRuntimeStore({
        getRepos: () => [repo],
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
        getBots: () => [{ id: 'bot-1', folderWorkspaceId: 'bot-home-1' }] as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
        getSettings: () => ({ workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() }) as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
        getGitHubCache: () => ({ pr: {} }) as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
        getWorktreeMeta: (id: string) => metaById.get(id) as never,
        getFolderWorkspaces: () => [],
        getAllWorkspaceLineage: () => ({}),
        getAllWorktreeLineage: () => ({}),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
        getWorkspaceSession: () => ({ openFilesByWorktree: {} }) as never,
        listAutomations: () => {
          listAutomationsCalls += 1
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
          return automations as never
        },
        listAutomationRuns: () => {
          listAutomationRunsCalls += 1
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
          return retainedRuns as never
        }
      })

      let removedCount = 0
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
      const runtime = {
        onClientEvent: (listener: (event: { type: string }) => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        getExistingOrchestrationDb: () => null,
        getWorktreePs: async (_limit: number, _a: boolean, _b: boolean, worktreeId?: string) => ({
          truncated: false,
          worktrees: worktreeId ? [summaryById.get(worktreeId)!].filter(Boolean) : []
        }),
        getConnectedPairedServers: () => [],
        listConnectedClientSessions: () => [],
        listTerminals: async () => ({ terminals: [], truncated: false }),
        getLocalProvider: () => ({ listProcesses: async () => [] }),
        removeManagedWorktree: async () => {
          removedCount += 1
          if (mutateMidBatch && removedCount === mutateMidBatch.atIndex) {
            automations.push({
              id: 'auto-recurring-new',
              name: 'New recurring target',
              enabled: true,
              bot: true,
              workspaceMode: 'existing',
              workspaceId: mutateMidBatch.attachExistingAutomationToWorktreeId
            })
            for (const listener of listeners) {
              listener({ type: 'automationsChanged' })
            }
          }
          return {}
        }
      } as unknown as OrcaRuntimeService

      scanWorkspaceCleanupOverride = async (_s, scanArgs, scanOpts) => {
        const ids = scanArgs?.worktreeIds ?? []
        for (const id of ids) {
          const prov = metaById.get(id)?.automationProvenance
          if (prov) {
            scanOpts?.findAutomationRun?.(prov.automationRunId)
          }
        }
        return {
          scannedAt: NOW,
          errors: [],
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture stub provides the subset of fields exercised by this test.
          candidates: ids.map((id) => ({
            worktreeId: id,
            executionHostId: 'local',
            repoId: 'repo-1',
            branch: summaryById.get(id)!.branch,
            path: summaryById.get(id)!.path,
            isMainWorktree: false,
            isPinned: false,
            isArchived: false,
            lastActivityAt: activityAt,
            reasons: withAutomationProvenance ? [] : ['unchanged'],
            blockers: [],
            git: {
              checkedAt: NOW,
              clean: true,
              merge: { aheadOfDefault: 0, mergedIntoDefault: true }
            },
            localContext: {
              terminalTabCount: 0,
              cleanEditorTabCount: 0,
              browserTabCount: 0,
              diffCommentCount: 0,
              newestDiffCommentAt: null
            }
          })) as never
        }
      }

      try {
        const rules = withAutomationProvenance
          ? getDefaultWorkspaceCleanupRules()
          : {
              ...getDefaultWorkspaceCleanupRules(),
              unchanged: { enabled: true, afterDays: 1 }
            }
        const passIndex = createPassBotAutomationIndex(store, runtime)
        try {
          // Simulate initial pass reading the index once before entering removal rechecks.
          const initialIdx = passIndex.read()
          if (withAutomationProvenance) {
            expect(initialIdx.getRun('run-0')?.status).toBe('completed')
          }
          const removals = Array.from({ length: workspaceCount }, (_, i) => {
            const summary = summaryById.get(`repo-1::/tmp/wt-${i}`)!
            const workspace: WorkspaceCleanupWorkspace = {
              ref: {
                worktreeId: summary.worktreeId,
                repoId: repo.id,
                repoName: repo.displayName,
                displayName: summary.displayName,
                branch: summary.branch,
                path: summary.path
              },
              repo,
              policy: { rules, source: 'global', inactiveActionSupported: false },
              input: {
                lastActivityAt: activityAt,
                reasons: ['bot-workspace'],
                blockers: [],
                git: {
                  checkedAt: NOW,
                  clean: true,
                  upstreamAhead: 0,
                  upstreamBehind: 0,
                  merge: { aheadOfDefault: 0, headInDefaultBranch: true }
                }
              },
              hasDedicatedBotProvenance: withAutomationProvenance,
              paneAgentStates: new Map(),
              removing: false,
              identity: summary.worktreeId,
              folderSiblings: [],
              localFolderKey: null,
              findPairedHeldFolders: async () => new Set(),
              readPairedFolderChildren: async () => ({ complete: true, children: [] })
            }
            return { workspace, ref: summary.worktreeId, reason: 'bot-workspace' as const }
          })

          const results = await removeWorkspacesForCleanup({
            runtime,
            store,
            globalRules: () => rules,
            removals,
            now: () => NOW,
            readAutomationIndex: passIndex.read
          })
          return {
            results,
            listAutomationsCalls,
            listAutomationRunsCalls,
            activeListenersBeforeDispose: listeners.size
          }
        } finally {
          passIndex.dispose()
          expect(listeners.size).toBe(0)
        }
      } finally {
        scanWorkspaceCleanupOverride = null
      }
    }

    // 1. N=75 vs 10N=750 removed workspaces with automation provenance and 10k retained runs:
    //    exactly ONE index build and ONE run-history listing per pass (never 75 or 750).
    const n75 = await runBatch(75, true)
    expect(n75.results[0]?.outcome).toEqual({ outcome: 'removed', reason: 'bot-workspace' })
    const n750 = await runBatch(750, true)
    expect(n75.results.every((r) => r.outcome.outcome === 'removed')).toBe(true)
    expect(n750.results.every((r) => r.outcome.outcome === 'removed')).toBe(true)
    expect(n75.listAutomationsCalls).toBe(1)
    expect(n750.listAutomationsCalls).toBe(1)
    expect(n75.listAutomationRunsCalls).toBe(1)
    expect(n750.listAutomationRunsCalls).toBe(1)

    // 2. Removed workspaces without automation provenance never list the 10k retained runs at all.
    const noProv75 = await runBatch(75, false)
    expect(noProv75.results.every((r) => r.outcome.outcome === 'removed')).toBe(true)
    expect(noProv75.listAutomationsCalls).toBe(1)
    expect(noProv75.listAutomationRunsCalls).toBe(0)

    // 3. Mid-batch automationsChanged invalidates the cached index so a newly targeted worktree stays kept.
    const mutated = await runBatch(5, true, {
      atIndex: 2,
      attachExistingAutomationToWorktreeId: 'repo-1::/tmp/wt-3'
    })
    expect(mutated.listAutomationsCalls).toBe(2)
    expect(mutated.listAutomationRunsCalls).toBe(2)
    expect(mutated.results[3]?.outcome).toMatchObject({
      outcome: 'kept',
      keepCause: 'bot-workspace-shared',
      keptOnRecheck: true
    })
    expect(mutated.results.filter((r) => r.outcome.outcome === 'removed')).toHaveLength(4)
  })
})
