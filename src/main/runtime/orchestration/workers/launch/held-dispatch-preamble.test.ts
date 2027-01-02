import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/dispatch-row-writer'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { codexProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type {
  AgentJournalPlainStatusItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_MAIL_QUOTING_RULE } from '#shared/orchestration/mailbox/agent-status-rule'
import { compactDispatchPromptForStatus } from '#shared/orchestration/workers/orca-dispatch-status-prompt'
import { chooseSessionDispatchPreamble, type HeldPreambleHost } from './held-dispatch-preamble'
import {
  buildDispatchPreamble,
  buildHeldDispatchPreamble,
  type PreambleParams
} from './worker-dispatch-preamble'

const SESSION = 'session-alpha-1'
const WORKER = 'orca_session_id:11111111-2222-4333-8444-555555555555'
const FULL_START = 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\n'
const SHORT_START =
  'You are working inside Orca, a multi-agent IDE. This is a new task for you, the same dispatched worker.\n'

// The worker_done rules both forms carry. The full form says them in `#` comments, wrapped to fit, so
// its comment text is compared with the wrapping and the `#` marks taken out.
const OUTCOME_RULE =
  '--outcome failed means only that you could not finish (e.g. no access to the repo). Finished work is succeeded even when results are bad (e.g. tests found bugs); list the problems in --body.'
const FILE_PATH_RULE = 'Name any file you made for the user by its full path.'

function commentText(text: string): string {
  return text.replace(/\n\s*#\s*/g, ' ')
}

function form(text: string): 'full' | 'short' {
  if (text.startsWith(FULL_START)) {
    return 'full'
  }
  if (text.startsWith(SHORT_START)) {
    return 'short'
  }
  throw new Error(`not a worker preamble: ${text.slice(0, 80)}`)
}

describe('follow-up dispatch preamble (#45461)', () => {
  let db: OrchestrationDb
  const opened: OrchestrationDb[] = []
  afterEach(() => {
    for (const each of opened.splice(0)) {
      each.close()
    }
    vi.restoreAllMocks()
  })

  function setup() {
    db = new OrchestrationDb(':memory:')
    opened.push(db)
    const run = db.runs.createRun({
      objective: 'worker follow-ups',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    let record: AgentSessionRecord = agentSessionRecordFixture()
    const items: AgentJournalRenderItem[] = []
    const submissions: AgentJournalSubmission[] = []
    let sequence = 0
    let committedSequence: number | null = null
    let journalFails = false
    let recordFails = false
    let busy = { working: false, prompt: false }
    // What happens in the chat while Orca awaits each read, such as a restart or the person's message.
    let duringJournalRead: (() => void) | null = null
    let duringWorkRead: (() => void) | null = null
    const reads = { journal: 0, work: 0 }
    const host: HeldPreambleHost = {
      // Every chat reads as this one, so only which chat it is tells them apart.
      deps: {
        store: {
          getRecord: (id) => {
            if (recordFails) {
              throw new Error('record store unreadable')
            }
            return { ...record, sessionId: id }
          }
        }
      },
      reads: {
        currentWorkAtRest: async () => {
          reads.work += 1
          const snapshot = { ...busy }
          // The journal position this busy state was read at, as the host's read reports it.
          const cursor = { epoch: 'e1', sequence }
          duringWorkRead?.()
          return {
            working: () => snapshot.working,
            hasActionablePrompt: () => snapshot.prompt,
            cursor
          }
        }
      },
      journalReads: async () => {
        if (journalFails) {
          throw new Error('journal unreadable')
        }
        return {
          sendContextRetained: async (operationId, fence) => {
            reads.journal += 1
            const cursor = { epoch: 'e1', sequence }
            const sent = submissions.find(
              (submission) => submission.clientMessageId === operationId
            )
            const retained =
              sent?.dispatchState === 'accepted' &&
              sent.submittedSequence !== undefined &&
              sent.fence === fence &&
              !items.some(
                (item) =>
                  item.sequence > sent.submittedSequence! &&
                  item.body.kind === 'status' &&
                  (item.body.presentation === 'compaction' || item.body.contextClear !== undefined)
              )
            duringJournalRead?.()
            return { cursor, retained }
          },
          cursor: async () => ({ epoch: 'e1', sequence: committedSequence ?? sequence })
        }
      }
    }
    let previous: string | null = null
    /** Dispatches a task into the chat, as worker-start and each follow-up do; the agent takes it. */
    async function dispatch(
      spec: string,
      options: {
        sessionId?: string
        taken?: AgentJournalSubmission['dispatchState']
        unplaced?: true
        params?: Partial<PreambleParams>
        /** The fence the send read, when a restart moved the record's since. */
        fence?: number
      } = {}
    ) {
      const task = db.tasks.createTask({ runId: run.id, spec })
      const context = db.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle: WORKER,
        creator: { kind: 'terminal', handle: 'term_coordinator' },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      if (previous) {
        db.db
          .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
          .run(previous, context.id)
      }
      previous = context.id
      const operationId = `op-${context.id}`
      const params: PreambleParams = {
        taskId: task.id,
        dispatchId: context.id,
        taskSpec: spec,
        coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
        workerHandle: WORKER,
        ...options.params
      }
      // The send carries the fence of the runtime it reads, as both delivery paths do.
      const fence = options.fence ?? record.lease.runtimeFence
      const sessionId = options.sessionId ?? SESSION
      const choice = { db, host, dispatchId: context.id, sessionId, operationId, fence, params }
      const { text, fallback } = await chooseSessionDispatchPreamble(choice)
      sequence += 1
      submissions.push({
        clientMessageId: operationId,
        fence,
        payloadFingerprint: 'f',
        dispatchState: options.taken ?? 'accepted',
        providerItemId: null,
        reason: null,
        submittedAt: sequence,
        resolvedAt: sequence,
        ...(options.unplaced ? {} : { submittedSequence: sequence })
      })
      // The worker reports before each follow-up, as a finished worker does.
      db.db
        .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
        .run(context.id)
      return { text, fallback, form: form(text), params, choice }
    }
    /** The same Dispatch's send delivered again, as the same operation unless one is given. */
    async function again(
      sent: Awaited<ReturnType<typeof dispatch>>,
      operationId = sent.choice.operationId,
      paramsOverride?: Partial<PreambleParams>
    ) {
      const { text } = await chooseSessionDispatchPreamble({
        ...sent.choice,
        operationId,
        params: paramsOverride ? { ...sent.choice.params, ...paramsOverride } : sent.choice.params
      })
      return { text, form: form(text) }
    }
    function status(body: Omit<AgentJournalPlainStatusItem, 'kind'>) {
      sequence += 1
      items.push({
        itemId: `row-${sequence}`,
        revision: 1,
        sequence,
        observedAt: sequence,
        body: { kind: 'status', ...body }
      })
    }
    return {
      dispatch,
      again,
      status,
      reads,
      duringJournalRead: (change: (() => void) | null) => {
        duringJournalRead = change
      },
      duringWorkRead: (change: (() => void) | null) => {
        duringWorkRead = change
      },
      sequence: () => sequence,
      setCommittedSequence: (next: number | null) => {
        committedSequence = next
      },
      failRecord: (fails: boolean) => {
        recordFails = fails
      },
      setRecord: (next: AgentSessionRecord) => {
        record = next
      },
      record: () => record,
      setBusy: (next: typeof busy) => {
        busy = next
      },
      failJournal: () => {
        journalFails = true
      }
    }
  }

  it('sends the full preamble first, then the short form into the same live chat', async () => {
    const chat = setup()
    const first = await chat.dispatch('first task')
    expect(first.form).toBe('full')
    const second = await chat.dispatch('second task')
    expect(second.form).toBe('short')
    const { text, params } = second
    // Everything this Dispatch needs: its IDs, the commands that carry them, and the task.
    expect(text).toContain(`Your task ID is: ${params.taskId}`)
    expect(text).toContain(`Your Orca session ID is: ${WORKER}`)
    expect(text).toContain(`orca orchestration ask --from ${WORKER} --question '<your question>'`)
    expect(text).toContain(
      `--type escalation --subject 'Blocked: <reason>' --body '<details>' --task-id ${params.taskId} --dispatch-id ${params.dispatchId}`
    )
    expect(text).toContain(
      `--type worker_done --subject '<short status>' --body '<3-sentence summary: what you did, what you found, what remains>' --task-id ${params.taskId} --dispatch-id ${params.dispatchId} --outcome succeeded`
    )
    // It names no command that may not exist, such as `orchestration brief`, and recaps the key rules.
    expect(text).not.toContain('orchestration brief')
    expect(text).toContain('end your turn (never a local question prompt such as AskUserQuestion)')
    expect(text).toContain('finish with exactly one worker_done, then return to an idle prompt.')
    // The one rule whose loss costs other people's work stays, in case the agent comes back without
    // the earlier text (a tools refresh whose resume opened a new conversation).
    const stashRule = first.text
      .split('\n')
      .find((line) => line.startsWith('Every worktree of a repository shares one `git stash`'))
    expect(stashRule).toContain('Never run a bare `git stash pop`')
    expect(text.split('\n')).toContain(stashRule)
    // So does the quoting rule: report text reaches the shell as arguments, and a worker that lost the
    // earlier text would otherwise leave backticks and $() in it to the shell.
    expect(first.text).toContain(`# ${AGENT_MAIL_QUOTING_RULE}\n`)
    expect(text).toContain(`# ${AGENT_MAIL_QUOTING_RULE}\n`)
    // And the two worker_done rules whose loss costs the coordinator: how to pick the outcome (a worker
    // that cannot finish must not report success) and naming the files it made by full path.
    for (const rule of [OUTCOME_RULE, FILE_PATH_RULE]) {
      expect(commentText(first.text)).toContain(rule)
      expect(text).toContain(rule)
    }
    expect(text.endsWith('=== TASK ===\nsecond task')).toBe(true)
    // The recap of the rules that matter keeps it a good deal shorter than the full form, not half of it.
    expect(text.length).toBeLessThan(first.text.length * 0.6)
    // Status previews still read it as a dispatch with its task ID and body.
    expect(compactDispatchPromptForStatus(text, 200, (value) => value.replace(/\s+/g, ' '))).toBe(
      `You are working inside Orca, a multi-agent IDE. Your task ID is: ${params.taskId} === TASK === second task`
    )
    // A short form still counts from the full one before it.
    expect((await chat.dispatch('third task')).form).toBe('short')
  })

  it('prints the same command and sandbox lines as the full preamble, so a change to them reaches both', () => {
    const base: PreambleParams = {
      taskId: 'task_0123456789ab',
      dispatchId: 'ctx_0123456789ab',
      taskSpec: 'the task',
      coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
      workerHandle: WORKER
    }
    const cases: PreambleParams[] = [
      base,
      { ...base, devMode: true, unreadMail: true, runsInAntigravity: true },
      { ...base, cliCommand: 'orca-ide', runsOnNativeWindows: true, coordinatedFrom: 'laptop' }
    ]
    for (const params of cases) {
      const short = buildHeldDispatchPreamble(params)
      const fullLines = new Set(buildDispatchPreamble(params).split('\n'))
      expect(short).toContain(`  # ${AGENT_MAIL_QUOTING_RULE}\n`)
      const afterRules = 'restore your own entry with `git stash apply <sha>`.\n'
      const commands = short
        .slice(short.indexOf(afterRules) + afterRules.length)
        .split('=== TASK ===')[0]
        .split('\n')
        .filter((line) => line.trim() !== '')
      expect(commands.length).toBeGreaterThanOrEqual(5)
      expect(commands.filter((line) => !fullLines.has(line))).toEqual([])
    }
    // Antigravity runs these commands sandboxed, where they fail, unless told to bypass it.
    expect(buildHeldDispatchPreamble(cases[1])).toContain('`BypassSandbox: true`')
    expect(buildHeldDispatchPreamble(cases[2])).toContain('with escalated permissions')
  })

  it('sends the short form only to agents whose own compaction Orca records (Claude, Codex)', async () => {
    const codex = setup()
    codex.setRecord({ ...codex.record(), provider: 'codex' })
    await codex.dispatch('first task')
    expect((await codex.dispatch('second task')).form).toBe('short')

    // ACP agents report only the /compact Orca sends, never their own.
    const cursor = setup()
    cursor.setRecord({ ...cursor.record(), provider: 'cursor' })
    await cursor.dispatch('first task')
    expect((await cursor.dispatch('second task')).form).toBe('full')

    const antigravity = setup()
    antigravity.setRecord({ ...antigravity.record(), provider: 'antigravity' })
    await antigravity.dispatch('first task', { params: { runsInAntigravity: true } })
    expect(
      (await antigravity.dispatch('second task', { params: { runsInAntigravity: true } })).form
    ).toBe('full')

    // A chat switched to another agent names it before that agent's conversation exists.
    const switched = setup()
    await switched.dispatch('first task')
    switched.setRecord({ ...switched.record(), provider: 'opencode' })
    expect((await switched.dispatch('second task')).form).toBe('full')

    // Nothing is read or kept for other agents, so a later switch to Claude starts from the full form.
    const back = setup()
    back.setRecord({ ...back.record(), provider: 'cursor' })
    await back.dispatch('first task')
    expect(back.reads).toEqual({ journal: 0, work: 0 })
    back.setRecord({ ...back.record(), provider: 'claude' })
    expect((await back.dispatch('second task')).form).toBe('full')
    expect((await back.dispatch('third task')).form).toBe('short')
  })

  it("sends the full preamble again after the agent's own compaction or a /compact that ran", async () => {
    const chat = setup()
    await chat.dispatch('first task')
    expect((await chat.dispatch('second task')).form).toBe('short')
    chat.status({ text: 'Context compacted', presentation: 'compaction' })
    expect((await chat.dispatch('third task')).form).toBe('full')
    // The full one sent after the compaction is what the next follow-up counts from.
    expect((await chat.dispatch('fourth task')).form).toBe('short')
  })

  it('keeps the short form after a /compact the agent refused, which compacted nothing', async () => {
    const chat = setup()
    await chat.dispatch('first task')
    chat.status({ text: 'Compaction skipped', presentation: 'compaction-skipped' })
    expect((await chat.dispatch('second task')).form).toBe('short')
  })

  it('sends the full preamble after a /clear', async () => {
    const chat = setup()
    await chat.dispatch('first task')
    chat.status({
      text: 'Context cleared',
      contextClear: { operationId: 'clear-1', afterFence: 7, clearedAt: 5 }
    })
    expect((await chat.dispatch('second task')).form).toBe('full')
  })

  it('sends the full preamble when the rules the chat holds differ, such as sub-dispatch turned on', async () => {
    const chat = setup()
    await chat.dispatch('first task', { params: { canDispatchSubWorkers: false } })
    const changed = await chat.dispatch('second task', { params: { canDispatchSubWorkers: true } })
    expect(changed.form).toBe('full')
    expect(changed.text).toContain('=== SUB-DISPATCH ===')
    expect(
      (await chat.dispatch('third task', { params: { canDispatchSubWorkers: true } })).form
    ).toBe('short')
  })

  it('sends the full preamble while the chat is busy, since the send waits there as a card', async () => {
    const chat = setup()
    await chat.dispatch('first task')
    chat.setBusy({ working: true, prompt: false })
    expect((await chat.dispatch('second task')).form).toBe('full')
    chat.setBusy({ working: false, prompt: true })
    expect((await chat.dispatch('third task')).form).toBe('full')
    chat.setBusy({ working: false, prompt: false })
    expect((await chat.dispatch('fourth task')).form).toBe('short')
  })

  it('sends the full preamble after a restart, even one that resumed the same conversation', async () => {
    const chat = setup()
    await chat.dispatch('first task')
    chat.setRecord({
      ...chat.record(),
      lease: agentSessionLeaseFixture({ runtimeFence: 8 })
    })
    expect((await chat.dispatch('second task')).form).toBe('full')
    // A restart after the send read its fence: the send still carries the old one.
    await chat.dispatch('third task')
    chat.setRecord({ ...chat.record(), lease: agentSessionLeaseFixture({ runtimeFence: 9 }) })
    expect((await chat.dispatch('fourth task', { fence: 8 })).form).toBe('full')
  })

  it('sends the full preamble when the agent restarts, stops or rewinds while the follow-up is chosen', async () => {
    const restarted = setup()
    await restarted.dispatch('first task')
    restarted.duringJournalRead(() =>
      restarted.setRecord({
        ...restarted.record(),
        lease: agentSessionLeaseFixture({ runtimeFence: 8 })
      })
    )
    expect((await restarted.dispatch('second task')).form).toBe('full')

    const stopped = setup()
    await stopped.dispatch('first task')
    stopped.duringWorkRead(() =>
      stopped.setRecord({
        ...stopped.record(),
        lease: agentSessionLeaseFixture({ claimStatus: 'released', ownerProcess: null })
      })
    )
    expect((await stopped.dispatch('second task')).form).toBe('full')

    const rewound = setup()
    await rewound.dispatch('first task')
    rewound.duringWorkRead(() =>
      rewound.setRecord({
        ...rewound.record(),
        rewind: {
          operationId: 'rewind-1',
          callerKey: 'client-1',
          itemId: 'item-1',
          expectedEpoch: 'epoch-1',
          phase: 'prepared'
        }
      })
    )
    expect((await rewound.dispatch('second task')).form).toBe('full')

    // Nothing changed while it read: short.
    const steady = setup()
    await steady.dispatch('first task')
    steady.duringJournalRead(() => {})
    expect((await steady.dispatch('second task')).form).toBe('short')
  })

  it('lets the send ask again, inside its admission write, whether the chat is still in the runtime that held the preamble', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const chat = setup()
    await chat.dispatch('first task')
    const second = await chat.dispatch('second task')
    expect(second.form).toBe('short')
    const held = chat.record()
    expect(second.fallback?.stillHeld()).toBe(true)

    // None of these writes a journal row, so the cursor guard cannot see them; the record does.
    chat.setRecord({
      ...held,
      lease: agentSessionLeaseFixture({ runtimeFence: held.lease.runtimeFence + 1 })
    })
    expect(second.fallback?.stillHeld()).toBe(false)
    chat.setRecord({
      ...held,
      lease: agentSessionLeaseFixture({ claimStatus: 'released', ownerProcess: null })
    })
    expect(second.fallback?.stillHeld()).toBe(false)
    chat.setRecord({
      ...held,
      providerHandleChain: [
        ...held.providerHandleChain,
        {
          linkId: 'link-2',
          origin: 'created',
          mintedAtFence: held.lease.runtimeFence,
          observedAt: 2_000,
          handle: codexProviderHandle('thread-beta')
        }
      ]
    })
    expect(second.fallback?.stillHeld()).toBe(false)
    chat.failRecord(true)
    expect(second.fallback?.stillHeld()).toBe(false)

    chat.failRecord(false)
    chat.setRecord(held)
    expect(second.fallback?.stillHeld()).toBe(true)
  })

  it('sends the full preamble when the chat turns busy while the journal is read', async () => {
    const chat = setup()
    await chat.dispatch('first task')
    chat.duringJournalRead(() => chat.setBusy({ working: true, prompt: false }))
    expect((await chat.dispatch('second task')).form).toBe('full')
  })

  it('sends the full preamble when the journal moves between its read and the busy read', async () => {
    // A compaction that ends between the two reads is in neither: the window was read before its row
    // was written, and the chat is idle again by the busy read.
    const compacted = setup()
    await compacted.dispatch('first task')
    compacted.duringJournalRead(() =>
      compacted.status({ text: 'Context compacted', presentation: 'compaction' })
    )
    expect((await compacted.dispatch('second task')).form).toBe('full')
    compacted.duringJournalRead(null)
    expect((await compacted.dispatch('third task')).form).toBe('short')

    // Any row written in between moves it, since Orca can't tell what it was.
    const moved = setup()
    await moved.dispatch('first task')
    moved.duringJournalRead(() => moved.status({ text: 'Model changed' }))
    expect((await moved.dispatch('second task')).form).toBe('full')
  })

  it('replays the exact rendered text when the same send of a Dispatch is delivered twice', async () => {
    const chat = setup()
    const first = await chat.dispatch('first task')
    const second = await chat.dispatch('second task')
    expect(second.form).toBe('short')
    // The agent took it and is working, and unreadMail flipped to true: a fresh choice would be
    // full or add the mail notice, changing the payload under the same operation ID.
    chat.setBusy({ working: true, prompt: false })
    const replayedShort = await chat.again(second, second.choice.operationId, { unreadMail: true })
    expect(replayedShort.form).toBe('short')
    expect(replayedShort.text).toBe(second.text)
    const replayedFull = await chat.again(first, first.choice.operationId, { unreadMail: true })
    expect(replayedFull.form).toBe('full')
    expect(replayedFull.text).toBe(first.text)
    // Another send of the same Dispatch is a new operation, chosen afresh.
    expect((await chat.again(second, 'op-another-send')).form).toBe('full')
  })

  it('sends the full preamble when the agent stopped, since its next start may open a new conversation', async () => {
    const chat = setup()
    await chat.dispatch('first task')
    chat.setRecord({
      ...chat.record(),
      lease: agentSessionLeaseFixture({ claimStatus: 'released', ownerProcess: null })
    })
    expect((await chat.dispatch('second task')).form).toBe('full')
  })

  it('sends the full preamble when a resume opened another provider conversation or agent', async () => {
    const chat = setup()
    await chat.dispatch('first task')
    const record = chat.record()
    chat.setRecord({
      ...record,
      providerHandleChain: [
        ...record.providerHandleChain,
        {
          linkId: 'link-2',
          origin: 'created',
          mintedAtFence: record.lease.runtimeFence,
          observedAt: 2_000,
          handle: codexProviderHandle('thread-beta')
        }
      ]
    })
    expect((await chat.dispatch('second task')).form).toBe('full')
  })

  it('sends the full preamble into another session, after a send the agent never took or Orca never placed, and when the journal is unreadable', async () => {
    const other = setup()
    await other.dispatch('first task')
    expect((await other.dispatch('second task', { sessionId: 'session-beta-22' })).form).toBe(
      'full'
    )

    const refused = setup()
    await refused.dispatch('first task', { taken: 'rejected' })
    expect((await refused.dispatch('second task')).form).toBe('full')

    const unplaced = setup()
    await unplaced.dispatch('first task', { unplaced: true })
    expect((await unplaced.dispatch('second task')).form).toBe('full')

    const unreadable = setup()
    await unreadable.dispatch('first task')
    unreadable.failJournal()
    expect((await unreadable.dispatch('second task')).form).toBe('full')
  })

  it("sends the full preamble, and still dispatches, when the chat's record cannot be read", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const chat = setup()
    await chat.dispatch('first task')
    chat.failRecord(true)
    const failed = await chat.dispatch('second task')
    expect(failed.form).toBe('full')
    chat.failRecord(false)
    // Its send delivered again still carries the full form, though a fresh choice would be short.
    expect((await chat.again(failed)).form).toBe('full')
    // Orca could not tell what that send left in the chat, so the next one is full too.
    expect((await chat.dispatch('third task')).form).toBe('full')
    expect((await chat.dispatch('fourth task')).form).toBe('short')
  })

  it('sends the full preamble when a write commits before the acknowledged work cursor catches up', async () => {
    const chat = setup()
    await chat.dispatch('first task')
    // A compaction commits after operationWindow while the acknowledged work.cursor still reports N.
    chat.duringJournalRead(() => {
      chat.setCommittedSequence(chat.sequence() + 1)
    })
    expect((await chat.dispatch('second task')).form).toBe('full')
  })

  it('keeps the full fallback text without retention when replaceReceipt cannot read the record', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const chat = setup()
    await chat.dispatch('first task')
    const second = await chat.dispatch('second task')
    expect(second.form).toBe('short')
    expect(second.fallback).toBeDefined()

    chat.failRecord(true)
    expect(() => second.fallback!.replaceReceipt()).not.toThrow()
    chat.failRecord(false)

    // Replaying the retried send keeps the exact full fallback text.
    const replayed = await chat.again(second)
    expect(replayed.form).toBe('full')
    expect(replayed.text).toBe(second.fallback!.fullText)
    // Because replaceReceipt could not read the record, no holds marker was saved: next follow-up sends full.
    expect((await chat.dispatch('third task')).form).toBe('full')
    expect((await chat.dispatch('fourth task')).form).toBe('short')
  })
})
