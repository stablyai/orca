import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationCompatibilityCallerAuthority } from '../../terminal-authority/orchestration-compatibility-authority'
import { answerWorkerApproval } from '../../../rpc/methods/orchestration/worker/worker-approval-answer'
import { AntigravityTerminalApprovalHolds } from './antigravity-terminal-approval-holds'
import { TerminalWorkerApprovals } from './terminal-worker-approvals'

const PANE = 'pane-agy-1'
const HANDLE = 'term_agy_worker'

const COMMAND_PROMPT_A = [
  'Command',
  '────────────────────────────────────────────────────────────',
  'Requesting permission for:',
  '   curl -sI https://example.com | head -n 1',
  'Run this command?',
  '  1. Yes, run command',
  "> 2. Yes, and always allow in this conversation for commands that start with 'curl'",
  "  3. Yes, and always allow for commands that start with 'curl' (Persist to settings.json)",
  '  4. No, cancel',
  '  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command',
  'esc to cancel                                  accept-edits'
]

const COMMAND_PROMPT_B = [
  'Command',
  '────────────────────────────────────────────────────────────',
  'Requesting permission for:',
  '   rm -rf /tmp/other',
  'Run this command?',
  '> 1. Yes, run command',
  '  2. No, cancel',
  '  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command',
  'esc to cancel                                  accept-edits'
]

const WORKING_SCREEN = [
  '● Ran (curl -sI https://example.com | head -n 1)',
  '⣷  Running command...',
  '────────────────────────────────────────────────────────────',
  '> Accept-edits mode: file edits auto-approved (shift+tab to cycle)',
  '────────────────────────────────────────────────────────────',
  'esc to cancel                                  accept-edits'
]

const DECLINED_SCREEN = [
  '● Ran (curl -sI https://example.com | head -n 1) failed',
  'Command',
  '  ⎿  User declined the tool call',
  '  ⎿  Interrupted · What should Antigravity CLI do instead?',
  '────────────────────────────────────────────────────────────',
  '> Accept-edits mode: file edits auto-approved (shift+tab to cycle)',
  '────────────────────────────────────────────────────────────',
  '? for shortcuts                                accept-edits'
]

let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

function setupHarness(initialScreen: readonly string[] = COMMAND_PROMPT_A) {
  let screen: readonly string[] | null = initialScreen
  let working = false
  let bound = true
  let incarnation = 'inc-1'
  let agentType: string | undefined = 'antigravity'
  const sentKeys: { handle: string; key: string }[] = []
  let onSendKey: ((key: string) => boolean) | null = null
  let beforeWrite: (() => void) | null = null
  const timers: { run: () => void; cancelled: boolean }[] = []

  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.runs.createRun({
    objective: 'agy approval test',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = database.tasks.createTask({ runId: run.id, spec: 'fetch endpoint' })
  const dispatch = database.dispatches.createDispatchContext({
    taskId: task.id,
    assigneeHandle: HANDLE,
    assigneePaneKey: PANE,
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })

  const holds = new AntigravityTerminalApprovalHolds({
    notify: () => {},
    resolveWorker: () => (bound ? { db: database, handle: HANDLE, dispatch } : null),
    readAgentType: () => agentType,
    isPaneWorking: () => working,
    processIncarnation: () => incarnation,
    readScreen: () => screen,
    sendKey: async (handle, key, stillOpen) => {
      beforeWrite?.()
      if (!stillOpen()) {
        return false
      }
      sentKeys.push({ handle, key })
      return onSendKey ? onSendKey(key) : true
    },
    setTimer: (run) => {
      const entry = { run, cancelled: false }
      timers.push(entry)
      return {
        cancel: () => {
          entry.cancelled = true
        }
      }
    }
  })

  const mailRowSchema = z.object({
    subject: z.string(),
    body: z.string(),
    to_handle: z.string(),
    payload: z.string().nullable()
  })
  const mailRows = () =>
    mailRowSchema
      .array()
      .parse(
        database.db
          .prepare('SELECT subject, body, to_handle, payload FROM messages ORDER BY sequence ASC')
          .all()
      )

  return {
    database,
    dispatch,
    holds,
    sentKeys,
    mailRows,
    setScreen: (next: readonly string[] | null) => {
      screen = next
    },
    setWorking: (next: boolean) => {
      working = next
    },
    setBound: (next: boolean) => {
      bound = next
    },
    setIncarnation: (next: string) => {
      incarnation = next
    },
    setAgentType: (next: string | undefined) => {
      agentType = next
    },
    setBeforeWrite: (fn: () => void) => {
      beforeWrite = fn
    },
    setOnSendKey: (fn: (key: string) => boolean) => {
      onSendKey = fn
    },
    flushLastTimer: () => {
      const last = timers.at(-1)
      if (last && !last.cancelled) {
        last.run()
      }
    }
  }
}

/** A coordinator denying the worker's open command prompt with a reason; `proven` is the caller Orca can prove. */
async function denyWithReason(proven: OrchestrationCompatibilityCallerAuthority | null = null) {
  const h = setupHarness()
  let screen: readonly string[] = COMMAND_PROMPT_A
  const sent: string[] = []
  const approvals = new TerminalWorkerApprovals({
    getDb: () => h.database,
    isWaitingForMail: () => false,
    notify: () => {},
    resolveWorker: () => ({ db: h.database, handle: HANDLE, dispatch: h.dispatch }),
    canAnswerPane: () => true,
    processIncarnation: () => 'inc-1',
    readScreen: () => screen,
    readAgentType: () => 'antigravity',
    isPaneWorking: () => false,
    sendKey: async (_handle, key) => {
      sent.push(key)
      screen = DECLINED_SCREEN
      return true
    },
    setTimer: () => ({ cancel() {} })
  })

  const opened = await approvals.takeOpenApproval(PANE, h.dispatch.id)
  expect(opened).not.toBeNull()
  approvals.markReported(opened!.approvalId)

  const receipt = await answerWorkerApproval(
    {
      dispatch: h.dispatch.id,
      prompt: opened!.approvalId,
      decision: 'deny',
      reason: 'Use local fixture instead of hitting example.com',
      from: 'term_coord'
    },
    {
      runtime: {
        parts: {
          records: {
            getTerminalPaneKey: () => null,
            getLiveTerminalPaneKey: () => null,
            getTerminalHandleForPaneKey: () => null,
            getTerminalProcessIncarnation: () => null,
            resolveTerminalHandleByProcessIncarnation: () => null
          },
          orchestration: {
            getOrchestrationDb: () => h.database,
            verifyOrchestrationCompatibilityCaller: () => proven
          },
          mail: { notifyMessageArrived: () => {} },
          workers: { terminalWorkerApprovals: approvals },
          registry: { getTerminalLivenessVerdict: () => null }
        }
      },
      orchestrationCaller: undefined
    },
    { answeredBy: 'coordinator', reason: 'Use local fixture instead of hitting example.com' }
  )
  return { h, sent, opened, receipt }
}

describe('AntigravityTerminalApprovalHolds', () => {
  it('sends the refuse-once key on deny and mails the coordinator reason through answerWorkerApproval', async () => {
    const { h, sent, opened, receipt } = await denyWithReason()

    expect(sent).toEqual(['4'])
    expect(receipt).toMatchObject({
      approvalId: opened!.approvalId,
      decision: 'deny',
      option: 'No, cancel',
      reasonMessageId: expect.any(String)
    })
    const rows = h.mailRows()
    expect(
      rows.some(
        (row) =>
          row.to_handle === `dispatch:${h.dispatch.id}` && row.body.includes('Use local fixture')
      )
    ).toBe(true)
    const closed = rows.find((row) => row.subject === 'Worker approval answered')
    expect(closed?.body).toContain('Denied by the coordinator')
    expect(closed?.body).toContain("The agent's answer could not carry the reason")
  })

  it.each([
    { caller: 'a terminal Orca can prove', handle: 'term_coord', mark: 0 },
    { caller: 'any other caller', handle: 'term_else', mark: 1 }
  ])('marks the mailed reason by who answered: $caller', async ({ handle, mark }) => {
    const { h, receipt } = await denyWithReason({
      hostScope: { kind: 'local', hostId: 'local' },
      terminalHandle: handle,
      paneKey: 'pane-coord',
      processIncarnation: 'inc-coord',
      launchTokenHash: 'hash'
    })

    const reasonMail = h.database.inbox.getMessageById(receipt.reasonMessageId!)
    expect(reasonMail?.sender_unverified).toBe(mark)
  })

  it('refuses with approval_not_open and sends no keystroke when a different prompt replaced the original', async () => {
    const h = setupHarness(COMMAND_PROMPT_A)
    const payload = await h.holds.takeOpenApproval(PANE, h.dispatch.id)
    h.holds.markReported(payload!.approvalId)

    // Prompt A was replaced by Prompt B before the coordinator answered Prompt A.
    h.setScreen(COMMAND_PROMPT_B)
    const result = await h.holds.answer({
      dispatchId: h.dispatch.id,
      approvalId: payload!.approvalId,
      decision: 'allow',
      message: 'ok'
    })
    expect(result).toMatchObject({ ok: false, code: 'approval_not_open' })
    expect(h.sentKeys).toEqual([])
    expect(h.holds.isHeld(payload!.approvalId)).toBe(false)
  })

  it('sends no keystroke when another prompt replaces the original while the send is queued', async () => {
    const h = setupHarness(COMMAND_PROMPT_A)
    const payload = await h.holds.takeOpenApproval(PANE, h.dispatch.id)
    h.setBeforeWrite(() => h.setScreen(COMMAND_PROMPT_B))
    const result = await h.holds.answer({
      dispatchId: h.dispatch.id,
      approvalId: payload!.approvalId,
      decision: 'allow',
      message: 'ok'
    })
    expect(result).toMatchObject({ ok: false, code: 'approval_not_open' })
    expect(h.sentKeys).toEqual([])
  })

  it('prevents duplicate keystrokes on concurrent answers via answering CAS state', async () => {
    const h = setupHarness(COMMAND_PROMPT_A)
    const payload = await h.holds.takeOpenApproval(PANE, h.dispatch.id)
    let releaseSend!: (accepted: boolean) => void
    const sendSpy = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          releaseSend = resolve
        })
    )
    const holds = new AntigravityTerminalApprovalHolds({
      notify: () => {},
      resolveWorker: () => ({ db: h.database, handle: HANDLE, dispatch: h.dispatch }),
      readAgentType: () => 'antigravity',
      isPaneWorking: () => false,
      processIncarnation: () => 'inc-1',
      readScreen: () =>
        sendSpy.mock.calls.length > 0 && resolved ? WORKING_SCREEN : COMMAND_PROMPT_A,
      sendKey: sendSpy,
      setTimer: () => ({ cancel() {} })
    })
    let resolved = false
    const opened = await holds.takeOpenApproval(PANE, h.dispatch.id)
    const first = holds.answer({
      dispatchId: h.dispatch.id,
      approvalId: opened!.approvalId,
      decision: 'allow',
      message: 'go'
    })
    await Promise.resolve()
    const second = await holds.answer({
      dispatchId: h.dispatch.id,
      approvalId: opened!.approvalId,
      decision: 'allow',
      message: 'go'
    })
    resolved = true
    releaseSend(true)
    expect(await first).toMatchObject({ ok: true })
    expect(second).toMatchObject({ ok: false, code: 'approval_not_open' })
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(payload).not.toBeNull()
  })

  it('refuses with approval_refused and keeps the hold open when the screen is temporarily unreadable', async () => {
    const h = setupHarness(COMMAND_PROMPT_A)
    const holds = new AntigravityTerminalApprovalHolds({
      notify: () => {},
      resolveWorker: () => ({ db: h.database, handle: HANDLE, dispatch: h.dispatch }),
      readAgentType: () => 'antigravity',
      isPaneWorking: () => false,
      processIncarnation: () => 'inc-1',
      readScreen: () => screen,
      sendKey: async (_handle, key) => {
        h.sentKeys.push({ handle: HANDLE, key })
        return true
      },
      setTimer: (run, delayMs) => {
        // Drive firstWithin (100ms) immediately without re-arming the 500ms dialog poll loop.
        if (delayMs < 500) {
          queueMicrotask(run)
        }
        return { cancel() {} }
      }
    })
    let screen: readonly string[] | null = COMMAND_PROMPT_A
    const payload = await holds.takeOpenApproval(PANE, h.dispatch.id)
    expect(payload).not.toBeNull()

    screen = null
    const result = await holds.answer({
      dispatchId: h.dispatch.id,
      approvalId: payload!.approvalId,
      decision: 'allow',
      message: 'go'
    })
    expect(result).toMatchObject({ ok: false, code: 'approval_refused' })
    expect(h.sentKeys).toEqual([])
    expect(holds.isHeld(payload!.approvalId)).toBe(true)
  })
})
