import { afterEach, expect, it } from 'vitest'
import type { ClaudePermissionHoldEnd } from '../../../../agent-hooks/server/claude-permission-hook-hold'
import { OrchestrationDb } from '../../db/orchestration-db'
import { TerminalWorkerApprovalHolds } from './terminal-worker-approval-holds'

const PANE = 'pane-1'
const HANDLE = 'term_worker'
const DIALOG = ['Do you want to proceed?', '❯ 1. Yes', '  2. No', 'Esc to cancel']
const COUNTDOWN_DIALOG = [...DIALOG, 'Claude will automatically block this request in 0:01']

let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

function mailBodies(database: OrchestrationDb): string[] {
  return database.db
    .prepare('SELECT body FROM messages')
    .all()
    .flatMap((row) =>
      typeof row === 'object' && row !== null && 'body' in row && typeof row.body === 'string'
        ? [row.body]
        : []
    )
}

async function mailAfter(database: OrchestrationDb, count: number): Promise<string[]> {
  for (let turn = 0; turn < 20 && mailBodies(database).length < count; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  return mailBodies(database)
}

/** A lead prompt held and reported to its coordinator, then left until its hold budget ends. */
async function leadPromptAtBudget(
  screenAtBudget: readonly string[],
  screenAtEscalation: readonly string[] = DIALOG
) {
  let screen = screenAtEscalation
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.createRun({
    objective: 'lead approval',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = database.createTask({ runId: run.id, spec: 'run a command' })
  const dispatch = database.createDispatchContext({
    taskId: task.id,
    assigneeHandle: HANDLE,
    assigneePaneKey: PANE,
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  let end: ((why: ClaudePermissionHoldEnd) => void) | undefined
  const holds = new TerminalWorkerApprovalHolds({
    getDb: () => database,
    isWaitingForMail: () => false,
    notify: () => {},
    resolveWorker: () => ({ db: database, handle: HANDLE, dispatch }),
    canAnswerPane: () => true,
    processIncarnation: () => 'inc-1',
    readScreen: () => screen,
    readToolRecord: async () => null,
    now: () => 1_700_000_000_000,
    setTimer: () => ({ cancel() {} })
  })
  const admit = (toolUseId: string): boolean =>
    holds.admit({
      event: {
        paneKey: PANE,
        connectionId: null,
        toolUseId,
        hookEventName: 'PermissionRequest',
        providerSession: {
          key: 'session_id',
          id: 'sess_1',
          transcriptPath: '/tmp/claude-transcript.jsonl'
        },
        payload: { state: 'blocked', prompt: '', toolName: 'Bash', toolInput: 'ls' }
      },
      promptId: `prompt-${toolUseId}`,
      openChannel: () => ({
        answer: async () => true,
        onEnd: (listener) => {
          end ??= listener
        }
      })
    })
  admit('toolu_bash_1')
  const approval = await holds.takeOpenApproval(PANE, dispatch.id)
  holds.markReported(approval?.approvalId ?? '')
  screen = screenAtBudget
  end?.('budget')
  return { database, holds, admit }
}

function toolRan(holds: TerminalWorkerApprovalHolds, toolUseId: string): void {
  holds.observe({
    paneKey: PANE,
    connectionId: null,
    toolUseId,
    hookEventName: 'PostToolUse',
    payload: { state: 'working', prompt: '' }
  })
}

// #54983: an unanswered dialog stays up past the hook's budget; "Nothing to do" read as answered.
it('sends the coordinator to the terminal when a lead dialog is still up at the hold budget', async () => {
  const { database, holds, admit } = await leadPromptAtBudget(DIALOG)

  const mail = (await mailAfter(database, 1)).join('\n')
  expect(mail).toContain("Tell the user to answer it in the worker's terminal.")
  expect(mail).not.toContain('Nothing to do')
  // The pane is free again: the dialog's next prompt is held, not refused as a second one.
  expect(admit('toolu_bash_2')).toBe(true)
  // A person's answer there replaces the terminal-only card instead of leaving it pinned.
  toolRan(holds, 'toolu_bash_1')
  expect((await mailAfter(database, 2))[1]).toContain("Allowed in the worker's terminal")
})

it('does not send the coordinator to a terminal whose dialog Claude is about to auto-block', async () => {
  const { database } = await leadPromptAtBudget(COUNTDOWN_DIALOG, COUNTDOWN_DIALOG)

  const mail = (await mailAfter(database, 1)).join('\n')
  expect(mail).toContain('Closed without an answer Quibo can name')
  expect(mail).not.toContain("Tell the user to answer it in the worker's terminal.")
})

it('names a lead prompt whose dialog left before the hold budget from its tool result', async () => {
  const { database, holds } = await leadPromptAtBudget([])

  expect(await mailAfter(database, 1)).toEqual([
    expect.stringContaining('Closed without an answer Quibo can name')
  ])
  toolRan(holds, 'toolu_bash_1')
  expect((await mailAfter(database, 2))[1]).toContain("Allowed in the worker's terminal")
})
