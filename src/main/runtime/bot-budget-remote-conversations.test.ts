import { expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import { OrchestrationDb } from './orchestration/db/orchestration-db'
import { botBudgetRemoteSourceId } from '#shared/bots/bot-budget-remote-source'
import { botBudgetAdmissionRefusal } from '#shared/bots/bot-budget-refusal'
import { ensureJournalBotBudgetSchema } from '../native-chat/agent-session-journal/database/journal-bot-budget-schema'
import {
  recordBotBudgetUnavailable,
  readBotBudgetStatus,
  writeBotBudgetPolicy
} from '../native-chat/agent-session-journal/bot-budget-policy'
import { applyJournalBotBudgetMaintenance } from '../native-chat/agent-session-journal/journal-bot-budget-maintenance'
import { settleBotBudgetRemoteAttempt } from './bot-budget-active-work'
import { readBotBudgetWork } from './orchestration/db/remote-owned/bot-budget-work-reads'
import { recordBotBudgetUnstartedWork } from './bot-budget-unstarted-work'
import type { OrcaRuntimeService } from './orca-runtime'
import type { BotBudgetUnavailable } from '#shared/bots/bot-daily-budget'
import { openRemoteRunLink } from './orchestration/db/remote-owned/remote-run-links'
import {
  reserveRemotePlacement,
  releaseRemotePlacement
} from './orchestration/db/remote-owned/remote-placements'

const NOW = Date.parse('2026-12-09T12:00:00.000Z')

async function settleProven(runtime: OrcaRuntimeService, db: OrchestrationDb, sourceId: string) {
  for (const attempt of readBotBudgetWork(db, { sourceIds: [sourceId] }).remoteAttempts) {
    await settleBotBudgetRemoteAttempt(runtime, 'bot', attempt)
  }
}

it('keeps conversation-local attempt one active after an old conversation ended attempt one', async () => {
  const db = new OrchestrationDb(':memory:')
  const journal = new Database(':memory:')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  ensureJournalBotBudgetSchema(journal, 0)
  journal.exec('BEGIN IMMEDIATE')
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the external record-store facade delegates coverage writes to the real journal SQL implementation.
    const runtime = {
      openAgentSessionRecordStore: async () => ({
        botBudgets: {
          markUnavailable: async (input: BotBudgetUnavailable) =>
            recordBotBudgetUnavailable(journal, input)
        }
      })
    } as unknown as OrcaRuntimeService
    const run = db.runs.createRun({
      objective: 'pairing replacement',
      coordinatorHandle: 'coordinator',
      coordinatorPaneKey: null
    })
    db.tasks.createTask({ id: 'task', runId: run.id, spec: 'existing task' })
    const oldLink = openRemoteRunLink(db, run.id, {
      environmentId: 'env',
      name: 'server',
      peerFingerprint: 'old-peer'
    })
    const first = reserveRemotePlacement(db, {
      link: oldLink,
      taskId: 'task',
      requestKey: 'request',
      creator: { kind: 'system' }
    })
    expect(first.sendAttempt).toBe(1)
    const oldSource = botBudgetRemoteSourceId({
      conversationId: oldLink.conversation_id,
      taskId: 'task',
      requestKey: 'request'
    })
    const oldCleanup = await recordBotBudgetUnstartedWork(runtime, ['bot'], oldSource, {
      now: NOW,
      incarnation: '1'
    })
    releaseRemotePlacement(db, {
      taskId: 'task',
      requestKey: 'request',
      conversationId: oldLink.conversation_id,
      sendAttempt: 1
    })
    await oldCleanup()
    applyJournalBotBudgetMaintenance(journal, {
      kind: 'bot-budget-unavailable-end',
      sourceId: oldSource,
      throughIncarnation: 1,
      now: NOW
    })
    const newLink = openRemoteRunLink(db, run.id, {
      environmentId: 'env',
      name: 'server',
      peerFingerprint: 'new-peer'
    })
    const second = reserveRemotePlacement(db, {
      link: newLink,
      taskId: 'task',
      requestKey: 'request',
      creator: { kind: 'system' }
    })
    expect(second.sendAttempt).toBe(1)
    const newSource = botBudgetRemoteSourceId({
      conversationId: newLink.conversation_id,
      taskId: 'task',
      requestKey: 'request'
    })
    expect(newSource).not.toBe(oldSource)
    await recordBotBudgetUnstartedWork(runtime, ['bot'], newSource, {
      now: NOW + 1,
      incarnation: '1'
    })
    // A late refusal/end belongs only to its original conversation.
    await settleProven(runtime, db, oldSource)
    applyJournalBotBudgetMaintenance(journal, {
      kind: 'bot-budget-unavailable-end',
      sourceId: oldSource,
      throughIncarnation: 2,
      now: NOW + 2
    })
    expect(
      journal
        .prepare(
          'SELECT source_id,incarnation FROM bot_budget_unavailable WHERE completed_at IS NULL'
        )
        .all()
    ).toEqual([{ source_id: newSource, incarnation: '1' }])
    const enabled = writeBotBudgetPolicy(
      journal,
      {
        botId: 'bot',
        enabled: true,
        limitMicrousd: 1_000_000,
        timezone: 'UTC',
        expectedRevision: 0
      },
      NOW + 3
    )
    expect(enabled.reason).toBe('accounting_unavailable')
    expect(botBudgetAdmissionRefusal(enabled)?.refusal.details).toEqual({
      reason: 'botBudgetAccountingUnavailable'
    })
    expect(readBotBudgetStatus(journal, 'bot', NOW + 3).incompleteTurns).toBe(1)
  } finally {
    vi.useRealTimers()
    journal.exec('ROLLBACK')
    journal.close()
    db.close()
  }
})

it('does not apply a new conversation refusal or through range to unknown work from an older conversation', async () => {
  const db = new OrchestrationDb(':memory:')
  const journal = new Database(':memory:')
  ensureJournalBotBudgetSchema(journal, 0)
  journal.exec('BEGIN IMMEDIATE')
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reconciliation writes through the real SQL coverage recorder.
    const runtime = {
      openAgentSessionRecordStore: async () => ({
        botBudgets: {
          markUnavailable: async (input: BotBudgetUnavailable) =>
            recordBotBudgetUnavailable(journal, input)
        }
      })
    } as unknown as OrcaRuntimeService
    const oldSource = botBudgetRemoteSourceId({
      conversationId: 'old',
      taskId: 'task',
      requestKey: 'request'
    })
    const newSource = botBudgetRemoteSourceId({
      conversationId: 'new',
      taskId: 'task',
      requestKey: 'request'
    })
    recordBotBudgetUnavailable(journal, {
      botId: 'bot',
      sourceId: oldSource,
      active: true,
      incarnation: '1',
      now: NOW
    })
    recordBotBudgetUnavailable(journal, {
      botId: 'bot',
      sourceId: newSource,
      active: true,
      incarnation: '1',
      now: NOW + 1
    })
    db.db
      .prepare(
        `INSERT INTO remote_placement_send_attempts(task_id,conversation_id,request_key,send_attempt,state,refused_at) VALUES('task','new','request',1,'refused',?)`
      )
      .run(NOW + 2)
    await settleProven(runtime, db, oldSource)
    await settleProven(runtime, db, newSource)
    applyJournalBotBudgetMaintenance(journal, {
      kind: 'bot-budget-unavailable-end',
      sourceId: newSource,
      throughIncarnation: 2,
      now: NOW + 3
    })
    expect(
      journal
        .prepare(
          'SELECT source_id,incarnation FROM bot_budget_unavailable WHERE completed_at IS NULL'
        )
        .all()
    ).toEqual([{ source_id: oldSource, incarnation: '1' }])
    recordBotBudgetUnavailable(journal, {
      botId: 'bot',
      sourceId: 'remote-task:task:request',
      active: true,
      incarnation: '1',
      now: NOW
    })
    await settleProven(runtime, db, 'remote-task:task:request')
    expect(
      journal
        .prepare('SELECT completed_at FROM bot_budget_unavailable WHERE source_id=?')
        .get('remote-task:task:request')
    ).toEqual({ completed_at: null })
  } finally {
    journal.exec('ROLLBACK')
    journal.close()
    db.close()
  }
})
