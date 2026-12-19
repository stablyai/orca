// Only when the Run's own coordinator answers a worker approval does its close note record as
// read/delivered without waking the coordinator; answers from another chat, an unowned CLI call,
// or a person in the UI still wake the coordinator as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { orchestrationMailNotice } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { WorkerApprovalPayload } from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import type { StructuredSendAnswer } from '../../../../native-chat/agent-session-journal/journal-mail-observation'
import { readCrewApprovals } from '../../crew/crew-query'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import type { StructuredMailboxPointerHost } from '../../mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import type { OrchestrationSessionCaller } from '../../addressing/orchestration-caller-identity'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../../rpc/callers/rpc-caller-identity'
import { workerApprovalAccess } from '../../../rpc/methods/orchestration/access/worker-approval-access'
import { answerWorkerApproval } from '../../../rpc/methods/orchestration/worker/worker-approval-answer'
import { approvalReportId, sendWorkerReport } from '../turn-stops/worker-turn-stop-report'
import { approvalReportId as approvalReportIdKind } from './worker-approval-report'

const COORDINATOR_SESSION = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
const OTHER_CHAT_SESSION = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')
const COORDINATOR_ADDRESS = formatOrcaSessionAddress(COORDINATOR_SESSION)
const OTHER_CHAT_ADDRESS = formatOrcaSessionAddress(OTHER_CHAT_SESSION)
const WORKER_HANDLE = 'term_worker_1'

function sessionCaller(sessionId: OrcaSessionId): OrchestrationSessionCaller {
  return {
    address: formatOrcaSessionAddress(sessionId),
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: sessionId,
    sessionId,
    workspaceId: 'repo::/w'
  }
}

class CoordinatorChat {
  private readonly cards = new Map<string, AgentJournalMessageItem>()

  host(): StructuredMailboxPointerHost {
    const observe = (operationId: string): StructuredSendAnswer =>
      this.cards.has(operationId) ? { kind: 'accepted' } : { kind: 'absent' }
    return {
      send: async (input) => {
        if (!input.stillOwed()) {
          return { kind: 'obsolete' }
        }
        if (!this.cards.has(input.operationId)) {
          this.cards.set(input.operationId, input.body)
        }
        input.admitted?.()
        return { kind: 'sent', state: 'accepted' }
      },
      observe: async (_sessionId, operationId) => observe(operationId),
      observeMail: async (attempt) => ({
        epoch: 'epoch-1',
        state: observe(attempt.operation_id),
        body: this.cards.get(attempt.operation_id) ?? null,
        withdrawal: 'unknown'
      }),
      wakeQueue: () => undefined,
      withdraw: async (_sessionId, operationId) => observe(operationId),
      idle: async () => true,
      currentFence: () => 1,
      watchJournal: () => () => undefined
    }
  }

  deliveredIds(): string[][] {
    return [...this.cards.values()].map(
      (body) => orchestrationMailNotice(body.from)?.messages.map(({ messageId }) => messageId) ?? []
    )
  }
}

async function drain(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  for (let turn = 0; turn < 10; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
}

describe('worker approval close coordinator wake suppression', () => {
  let db: OrchestrationDb
  let chat: CoordinatorChat
  let runId: string
  let runMailbox: string
  let taskId: string
  let dispatchId: string
  let delivery: OrchestrationStructuredMailboxPointerDelivery<{ typeFilter: string[] | undefined }>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(new Date('2026-12-17T06:00:00.000Z'))
    db = new OrchestrationDb(':memory:')
    chat = new CoordinatorChat()
    const run = db.createRun({
      objective: 'verify approval close wake behavior',
      coordinatorHandle: COORDINATOR_ADDRESS,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: COORDINATOR_SESSION
    })
    runId = run.id
    runMailbox = `run:${runId}`
    taskId = db.createTask({ runId, spec: 'run verification command' }).id
    dispatchId = db.createDispatchContext({
      taskId,
      assigneeHandle: WORKER_HANDLE,
      creator: { kind: 'session', orcaSessionId: COORDINATOR_SESSION },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
    delivery = new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) =>
        handle === runMailbox ? { sessionId: COORDINATOR_SESSION, dispatchId: null } : null,
      mailboxEnded: () => false,
      unresolvedCustody: () => 'elsewhere',
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'worker', agent: null }),
      host: chat.host()
    })
  })

  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  function openApprovalPayload(approvalId: string): WorkerApprovalPayload {
    return {
      v: 1,
      approvalId,
      state: 'open',
      worker: { handle: WORKER_HANDLE, dispatchId, taskId },
      allowedActions: ['allow', 'deny'],
      summary: { title: 'Run pnpm test', detail: 'pnpm test', reason: null }
    }
  }

  function reportPrompt(approval: WorkerApprovalPayload): string {
    const id = approvalReportId(dispatchId, approval.approvalId)
    const dispatch = db.getDispatchContextById(dispatchId)!
    expect(
      sendWorkerReport(
        db,
        { kind: 'local', dispatch },
        { from: WORKER_HANDLE, reason: 'needs-input', lastOutput: undefined, approval },
        id,
        {
          getDb: () => db,
          isWaitingForMail: () => false,
          notify: (handle) => {
            delivery.deliverForHandle(handle)
          },
          isChatMailbox: () => true,
          coordinatorApprovals: () => true
        }
      )
    ).toBe(true)
    return id
  }

  function answerApproval(
    approval: WorkerApprovalPayload,
    options: {
      person?: boolean
      from?: string
      orchestrationCaller?: OrchestrationSessionCaller
      reason?: string
    }
  ) {
    const params = {
      dispatch: dispatchId,
      prompt: approval.approvalId,
      decision: 'allow' as const,
      ...(options.from !== undefined ? { from: options.from } : {}),
      ...(options.reason !== undefined ? { reason: options.reason } : {})
    }
    const runtime = {
      getOrchestrationDb: () => db,
      coordinatorApprovalsEnabled: () => true,
      notifyMessageArrived: (handle: string) => {
        delivery.deliverForHandle(handle)
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answerWorkerApproval calls only isHeld and answer on terminalWorkerApprovals.
      terminalWorkerApprovals: {
        isHeld: () => true,
        answer: async () => ({
          ok: true as const,
          approval,
          optionLabel: 'Allow',
          reasonDelivered: true
        })
      } as unknown as Parameters<
        typeof answerWorkerApproval
      >[1]['runtime']['terminalWorkerApprovals']
    }
    const access = workerApprovalAccess({
      params,
      caller: options.from,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workerApprovalAccess reads only caller, orchestrationCaller, and runtime.coordinatorApprovalsEnabled.
      ctx: {
        caller: options.person ? DESKTOP_RPC_CALLER : LOCAL_CLI_RPC_CALLER,
        orchestrationCaller: options.orchestrationCaller,
        runtime
      } as unknown as Parameters<typeof workerApprovalAccess>[0]['ctx']
    })
    return answerWorkerApproval(
      params,
      { runtime, orchestrationCaller: options.orchestrationCaller },
      access
    )
  }

  it('wakes immediately on the approval prompt, then produces no coordinator wake when the Run coordinator answers itself', async () => {
    const approval = openApprovalPayload('apr_self_1')
    const promptId = reportPrompt(approval)
    await drain()
    expect(chat.deliveredIds()).toEqual([[promptId]])

    const receipt = await answerApproval(approval, {
      orchestrationCaller: sessionCaller(COORDINATOR_SESSION),
      reason: 'Safe test command'
    })
    expect(receipt).toMatchObject({ approvalId: approval.approvalId, decision: 'allow' })

    // Neither time passing nor an idle-edge redrive wakes the coordinator.
    await drain(60_000)
    delivery.deliverForHandle(runMailbox)
    await drain(60_000)
    expect(chat.deliveredIds()).toEqual([[promptId]])

    const closedId = approvalReportIdKind(dispatchId, approval.approvalId, 'closed')
    expect(db.getMessageById(closedId)).toMatchObject({
      subject: 'Worker approval answered',
      read: 1,
      delivered_at: expect.any(String)
    })
    expect(readCrewApprovals(db, [runMailbox])).toMatchObject([
      {
        approval: {
          approvalId: approval.approvalId,
          state: 'answered',
          outcome: { by: 'coordinator', decision: 'allow' }
        }
      }
    ])

    // A later real report wakes the coordinator with only the report, not the self-answered echo.
    const done = db.insertMessage({
      from: WORKER_HANDLE,
      to: runMailbox,
      subject: 'Tests passed',
      body: 'All green.',
      type: 'worker_done',
      runId,
      senderDispatchId: dispatchId
    })
    delivery.deliverForHandle(runMailbox)
    await drain()
    expect(chat.deliveredIds()).toEqual([[promptId], [done.id]])
  })

  it('leaves the close note unread for the next turn when a different chat or unowned CLI caller answers', async () => {
    const approval1 = openApprovalPayload('apr_other_chat_1')
    const prompt1 = reportPrompt(approval1)
    await drain()
    expect(chat.deliveredIds()).toEqual([[prompt1]])

    // Another chat answers (even with --from spoofing the coordinator): close note stays unread
    // (not self-suppressed) and rides along with the coordinator's next waking mail.
    await answerApproval(approval1, {
      from: COORDINATOR_ADDRESS,
      orchestrationCaller: sessionCaller(OTHER_CHAT_SESSION),
      reason: 'Approved from another chat'
    })
    const closed1 = approvalReportIdKind(dispatchId, approval1.approvalId, 'closed')
    expect(db.getMessageById(closed1)).toMatchObject({ read: 0, delivered_at: null })
    await drain(60_000)
    expect(chat.deliveredIds()).toEqual([[prompt1]])

    // The next waking mail folds the unread close note into the same turn.
    const approval2 = openApprovalPayload('apr_other_cli_2')
    const prompt2 = reportPrompt(approval2)
    await drain()
    expect(chat.deliveredIds()).toEqual([[prompt1], [closed1, prompt2]])
    expect(db.getMessageById(closed1)?.read).toBe(1)

    // Another chat or CLI caller without a session context also leaves the close note unread.
    await answerApproval(approval2, {
      from: OTHER_CHAT_ADDRESS,
      reason: 'Approved via CLI from another chat'
    })
    const closed2 = approvalReportIdKind(dispatchId, approval2.approvalId, 'closed')
    expect(db.getMessageById(closed2)).toMatchObject({ read: 0, delivered_at: null })
    await drain(60_000)
    expect(chat.deliveredIds()).toEqual([[prompt1], [closed1, prompt2]])

    const done = db.insertMessage({
      from: WORKER_HANDLE,
      to: runMailbox,
      subject: 'Tests passed',
      body: 'All green.',
      type: 'worker_done',
      runId,
      senderDispatchId: dispatchId
    })
    delivery.deliverForHandle(runMailbox)
    await drain()
    expect(chat.deliveredIds()).toEqual([[prompt1], [closed1, prompt2], [closed2, done.id]])
    expect(db.getMessageById(closed2)?.read).toBe(1)
  })

  it('leaves the close note unread for the next turn when a person answers the approval in the UI', async () => {
    const approval = openApprovalPayload('apr_person_1')
    const promptId = reportPrompt(approval)
    await drain()
    expect(chat.deliveredIds()).toEqual([[promptId]])

    const receipt = await answerApproval(approval, { person: true })
    expect(receipt).toMatchObject({ approvalId: approval.approvalId, decision: 'allow' })

    const closedId = approvalReportIdKind(dispatchId, approval.approvalId, 'closed')
    expect(db.getMessageById(closedId)).toMatchObject({
      subject: 'Worker approval answered',
      read: 0,
      delivered_at: null
    })
    expect(readCrewApprovals(db, [runMailbox])).toMatchObject([
      {
        approval: {
          approvalId: approval.approvalId,
          state: 'answered',
          outcome: { by: 'person', decision: 'allow' }
        }
      }
    ])

    await drain(60_000)
    expect(chat.deliveredIds()).toEqual([[promptId]])

    const done = db.insertMessage({
      from: WORKER_HANDLE,
      to: runMailbox,
      subject: 'Tests passed',
      body: 'All green.',
      type: 'worker_done',
      runId,
      senderDispatchId: dispatchId
    })
    delivery.deliverForHandle(runMailbox)
    await drain()
    expect(chat.deliveredIds()).toEqual([[promptId], [closedId, done.id]])
    expect(db.getMessageById(closedId)?.read).toBe(1)
  })
})
