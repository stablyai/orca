import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/journal-domain-dispatch'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/journal-domain-item'
import {
  readJournalDomainOperationWindow,
  type JournalOperationWindowAnchors
} from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { JournalSqlScope } from '../native-chat/agent-session-journal/journal-sql-scope'
import { codexTurnLifecycleIdentity } from '../codex/structured/journal/codex-structured-journal-translation-turns'
import type { AgentJournalItemIdentity } from '../../shared/agent-session/journal/agent-session-journal-identity'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalApprovalItem,
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalTurnLifecycleState
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { automationRunApprovalCallerKey } from '../../shared/orchestration/approvals/worker-approval-payload'
import { UNATTENDED_AUTOMATION_DENY_FEEDBACK } from '../automations/observation/automation-run-unattended-prompts'
import { watchBotTurnEnds } from './bot-run-turn-watch'

const target = { sessionId: 'chat', epoch: 'epoch' }
const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

const codexEcho = (ordinal: number): AgentJournalItemIdentity => ({
  provider: 'codex',
  threadId: 'thread',
  turnId: 'turn-1',
  ordinal
})

function chatJournal() {
  const turn = codexTurnLifecycleIdentity('thread', 'turn-1')
  const directory = mkdtempSync(join(tmpdir(), 'orca-bot-run-unattended-'))
  const db = new Database(join(directory, 'journal.sqlite'))
  cleanups.push(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1)`
  ).run()
  const facts = {
    identity: {
      sessionId: 'chat',
      workspaceId: 'workspace',
      hostId: 'host',
      agent: 'codex' as const,
      providerHandle: codexProviderHandle('thread')
    }
  }
  let now = 1_800_000_000_000
  const tx = <T>(run: () => T): T => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = run()
      db.exec('COMMIT')
      return value
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return {
    turnItemId: agentJournalItemKey(turn),
    startRunTurn: () => {
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'run' }]
      }
      const fingerprint = agentSessionSendBodyFingerprint('chat', body)
      tx(() =>
        applyJournalDomainSubmission(
          db,
          directory,
          target,
          {
            kind: 'submission',
            input: {
              clientMessageId: 'run',
              body,
              payloadFingerprint: fingerprint,
              fence: 1,
              origin: 'client',
              source: { kind: 'user' },
              handoverRecorded: true
            }
          },
          facts,
          now++
        )
      )
      tx(() =>
        applyJournalDomainDispatch(
          db,
          target,
          {
            kind: 'dispatch',
            input: {
              clientMessageId: 'run',
              state: 'pending',
              turnScope: { kind: 'thread' },
              fence: 1
            }
          },
          now++
        )
      )
      tx(() =>
        applyJournalDomainDispatch(
          db,
          target,
          {
            kind: 'dispatch',
            input: {
              clientMessageId: 'run',
              state: 'accepted',
              providerIdentity: codexEcho(0),
              fence: 1
            }
          },
          now++
        )
      )
      tx(() =>
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity: turn,
            body: {
              kind: 'turn',
              turnId: 'turn-1',
              state: 'running',
              userItemId: agentJournalSubmissionKey('run')
            },
            options: { turnScope: { kind: 'thread' }, fence: 1 }
          },
          now++
        )
      )
      return fingerprint
    },
    writeTurn: (state: AgentJournalTurnLifecycleState, outcome?: AgentJournalTurnOutcome) =>
      tx(() =>
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity: turn,
            body: {
              kind: 'turn',
              turnId: 'turn-1',
              state,
              ...(outcome ? { outcome } : {}),
              userItemId: agentJournalSubmissionKey('run')
            },
            options: { turnScope: { kind: 'thread' }, fence: 1 }
          },
          now++
        )
      ),
    writeTurnItem: (identity: AgentJournalItemIdentity, body: AgentJournalItemBody) =>
      tx(() =>
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity,
            body,
            options: {
              turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) },
              fence: 1
            }
          },
          now++
        )
      ),
    window: (anchors: JournalOperationWindowAnchors = { operationIds: ['run'] }) =>
      readJournalDomainOperationWindow(new JournalSqlScope(db, 'chat', 'epoch'), anchors)
  }
}

it('refuses permission prompts and fails questions for unattended bot runs while leaving own-Chat prompts pending', async () => {
  vi.useFakeTimers()
  try {
    const approvalIdentity = codexEcho(1)
    const approvalItemId = agentJournalItemKey(approvalIdentity)
    const startRun = async (unattended?: { runId: string; agent: string }) => {
      const journal = chatJournal()
      const fingerprint = journal.startRunTurn()
      const approvalBody: AgentJournalApprovalItem = {
        kind: 'approval',
        title: 'Run shell command',
        toolName: 'Bash',
        detail: 'rm -rf /tmp/test',
        declineFeedback: true,
        options: [
          { id: 'allow', label: 'Allow', intent: 'allow_once' },
          { id: 'deny', label: 'Deny', intent: 'reject_once' }
        ],
        resolution: {
          state: 'pending',
          selectedOptionId: null,
          resolvedBy: null,
          resolvedAt: null
        }
      }
      journal.writeTurnItem(approvalIdentity, approvalBody)

      let activePrompts: AgentJournalRenderItem[] = [
        {
          itemId: approvalItemId,
          revision: 1,
          sequence: 1,
          observedAt: 1_000,
          turnScope: { kind: 'turn', turnItemId: journal.turnItemId },
          body: approvalBody
        }
      ]
      const responses: {
        callerKey: string | undefined
        itemId: string
        optionId: string | undefined
        feedback: string | undefined
      }[] = []
      let emitEvent: (event: Record<string, unknown>) => void = () => {}
      const firstRead = Promise.withResolvers<void>()
      const host = {
        deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
        subscribeTurnCompletions: () => () => {},
        subscribe: async (listener: { emit: typeof emitEvent }) => {
          emitEvent = listener.emit
          return () => {}
        },
        currentWork: async () => ({ actionablePrompts: () => activePrompts }),
        approvalPrompt: async (_sessionId: string, itemId: string) =>
          activePrompts.find((item) => item.itemId === itemId) ?? null,
        respondToPrompt: async (
          caller: { callerKey?: string },
          request: { itemId: string; optionId?: string; feedback?: string }
        ) => {
          responses.push({
            callerKey: caller.callerKey,
            itemId: request.itemId,
            optionId: request.optionId,
            feedback: request.feedback
          })
          activePrompts = []
          journal.writeTurnItem(approvalIdentity, {
            ...approvalBody,
            resolution: {
              state: 'resolved',
              selectedOptionId: request.optionId ?? null,
              resolvedBy: caller.callerKey ?? null,
              resolvedAt: 2_000
            }
          })
          return {
            ok: true as const,
            replayed: false,
            fence: 1,
            cursor: { epoch: 'epoch', sequence: 1 },
            value: {
              itemId: request.itemId,
              revision: 2,
              resolution: {
                state: 'resolved' as const,
                selectedOptionId: request.optionId ?? null,
                resolvedBy: caller.callerKey ?? null,
                resolvedAt: 2_000
              }
            }
          }
        },
        journalReads: async () => ({
          queue: async () => ({ kind: 'get' as const, card: null }),
          operationWindow: async (anchors: JournalOperationWindowAnchors) => {
            firstRead.resolve()
            return journal.window(anchors)
          }
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements the watch host surface while executing real journal reads and approval settlement.
      const watch = watchBotTurnEnds(host as never, unattended ? { unattended } : undefined)
      const ended = watch.next({ sessionId: 'chat', clientMessageId: 'run', fingerprint })
      await firstRead.promise
      await vi.advanceTimersByTimeAsync(0)
      return {
        journal,
        responses,
        watch,
        ended,
        setPrompts: (next: AgentJournalRenderItem[]) => {
          activePrompts = next
        },
        emit: (event: Record<string, unknown>) => emitEvent(event)
      }
    }

    // 1. New-conversation bot run (`unattended`) refuses the permission prompt and records the result line.
    const unattendedRun = await startRun({ runId: 'run-42', agent: 'Claude' })
    expect(unattendedRun.responses).toEqual([
      {
        callerKey: automationRunApprovalCallerKey('run-42'),
        itemId: approvalItemId,
        optionId: 'deny',
        feedback: UNATTENDED_AUTOMATION_DENY_FEEDBACK
      }
    ])
    unattendedRun.journal.writeTurnItem(codexEcho(2), {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Continued without shell.' }]
    })
    unattendedRun.journal.writeTurn('completed', 'success')
    unattendedRun.emit({
      type: 'snapshot',
      page: {
        latestTurn: { turnId: 'turn-1', state: 'completed', outcome: 'success' },
        actionablePromptIds: [],
        working: false
      }
    })
    await vi.advanceTimersByTimeAsync(350)
    expect(await unattendedRun.ended).toEqual({
      outcome: 'success',
      message: 'Continued without shell.',
      error:
        'Orca refused 1 permission request nobody was there to approve: Run shell command. Give this automation Full access to allow it.'
    })

    // 2. New-conversation bot run fails at once on a question without answering it.
    const questionRun = await startRun({ runId: 'run-43', agent: 'Claude' })
    questionRun.setPrompts([
      {
        itemId: 'q-1',
        revision: 2,
        sequence: 2,
        observedAt: 1_500,
        turnScope: { kind: 'turn', turnItemId: questionRun.journal.turnItemId },
        body: {
          kind: 'question',
          question: 'Which branch?',
          options: [{ id: 'main', label: 'main' }],
          resolution: {
            state: 'pending',
            selectedOptionId: null,
            resolvedBy: null,
            resolvedAt: null
          }
        }
      }
    ])
    questionRun.emit({
      type: 'batch',
      actionablePromptIds: ['q-1'],
      batch: { items: [], submissions: [], removedItemIds: [] }
    })
    await vi.advanceTimersByTimeAsync(350)
    expect(await questionRun.ended).toEqual({
      outcome: 'failure',
      message: '',
      error:
        'Claude asked a question (Which branch?) and nobody was there to answer. Answer it in the chat, or give this automation Full access, then run it again.'
    })

    // 3. Own-Chat bot run (no `unattended`) leaves the permission prompt pending and waits.
    const ownChatRun = await startRun()
    expect(ownChatRun.responses).toEqual([])
    ownChatRun.watch.dispose()
    await expect(ownChatRun.ended).rejects.toThrow(/stopped watching/)

    // 4. Transient currentWork error does not kill a running unattended turn as unreadable.
    const flakyJournal = chatJournal()
    const flakyFingerprint = flakyJournal.startRunTurn()
    let failCurrentWork = true
    let flakyEmit: (event: Record<string, unknown>) => void = () => {}
    const flakyRead = Promise.withResolvers<void>()
    const flakyHost = {
      subscribeTurnCompletions: () => () => {},
      subscribe: async (listener: { emit: typeof flakyEmit }) => {
        flakyEmit = listener.emit
        return () => {}
      },
      currentWork: async () => {
        if (failCurrentWork) {
          failCurrentWork = false
          throw new Error('transient work read error')
        }
        return { actionablePrompts: () => [] }
      },
      journalReads: async () => ({
        queue: async () => ({ kind: 'get' as const, card: null }),
        operationWindow: async (anchors: JournalOperationWindowAnchors) => {
          flakyRead.resolve()
          return flakyJournal.window(anchors)
        }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements the watch host surface for transient error testing.
    const flakyEnded = watchBotTurnEnds(flakyHost as never, {
      unattended: { runId: 'run-44', agent: 'Claude' }
    }).next({ sessionId: 'chat', clientMessageId: 'run', fingerprint: flakyFingerprint })
    await flakyRead.promise
    await vi.advanceTimersByTimeAsync(0)
    flakyJournal.writeTurnItem(codexEcho(2), {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Recovered.' }]
    })
    flakyJournal.writeTurn('completed', 'success')
    flakyEmit({
      type: 'snapshot',
      page: {
        latestTurn: { turnId: 'turn-1', state: 'completed', outcome: 'success' },
        actionablePromptIds: [],
        working: false
      }
    })
    await vi.advanceTimersByTimeAsync(350)
    expect(await flakyEnded).toEqual({ outcome: 'success', message: 'Recovered.' })
  } finally {
    vi.useRealTimers()
  }
})
