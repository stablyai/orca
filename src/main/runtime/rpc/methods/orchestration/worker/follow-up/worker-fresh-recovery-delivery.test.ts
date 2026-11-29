import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../../rpc-test-harness'
import { chooseWorkerFollowUpPlacement } from './worker-follow-up-choice'
import { deliverWorkerDispatchPreamble } from '../start/readiness/deliver-worker-dispatch-preamble'
import {
  FOLLOW_UP_ADOPT_FALLBACK,
  FOLLOW_UP_ADOPT_POINTER
} from '../../../../../../../shared/orchestration/workspace-pr-copy'
import { floatingWorkspaceToWorktree } from '../../../../../../../shared/workspace/identity/floating-workspace-worktree'
import type { ResolvedWorktree } from '../../../../../workspaces/catalog/runtime-worktree-path-identity'

const sent = vi.hoisted((): string[] => [])
vi.mock('../../../../../orchestration/turn-delivery/send-agent-turn', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendAgentTurn: vi.fn(async (args: { turn: { body: string } }) => {
    sent.push(args.turn.body)
    return { prompt: undefined }
  })
}))

const WORKTREE = 'q::/w/q'
// Only id, name, branch and path reach placement and the prompt; the rest is a complete, inert row.
const BASE = floatingWorkspaceToWorktree('/w/q')
const ROW: ResolvedWorktree = {
  ...BASE,
  id: WORKTREE,
  repoId: 'q',
  hostId: undefined,
  displayName: 'q',
  branch: 'q',
  parentWorktreeId: null,
  childWorktreeIds: [],
  lineage: null,
  git: { path: '/w/q', head: '', branch: 'q', isBare: false, isMainWorktree: false }
}
const SELECTOR = "'id:q::/w/q'"
const RECEIPT =
  'Its completion receipt: At report time, Orca found no workspace for org/q under your workspace (cited: #17).'

// A fresh follow-up agent (started fresh, or a reopen refused before spawning) carries the earlier
// receipt in its Task. Placement reads the workspace once; the prompt's own YOUR WORKSPACE block
// comes from a second, independent read at delivery. When only that second read fails, the prompt
// must not send the agent to a block it does not contain.
describe('a fresh follow-up whose final workspace read fails', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    harness.cleanup()
    vi.restoreAllMocks()
    sent.length = 0
  })

  /** An earlier worker on WORKTREE whose report the check found outside (org/q#17). */
  function earlierWorker() {
    const { db, runtime } = harness.setup()
    const run = db.createRun({ objective: 'o', coordinatorHandle: null, coordinatorPaneKey: null })
    const task = db.createTask({ runId: run.id, spec: 'Make the change' })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions: { agent: 'claude' },
      creator: { kind: 'system' },
      maxDepth: 2
    })
    db.recordWorkerStage({
      dispatchId: dispatch.id,
      stage: 'input',
      worktreeId: WORKTREE,
      terminalHandle: 'term_old'
    })
    db.db.prepare('UPDATE tasks SET result = ? WHERE id = ?').run(
      JSON.stringify({
        outcome: 'succeeded',
        subject: 'Opened org/q#17',
        workspaceCheck: {
          version: 1,
          state: 'complete',
          outside: [{ forgeHost: 'github.com', owner: 'org', repo: 'q', number: 17 }]
        }
      }),
      task.id
    )
    return { db, runtime, run, latest: db.getDispatchContextById(dispatch.id)! }
  }

  /** The workspace reads in order: placement's, then the delivered prompt's. */
  function workspaceReads(
    runtime: ReturnType<typeof earlierWorker>['runtime'],
    final: 'ok' | 'fail'
  ) {
    const show = vi.spyOn(runtime, 'showManagedTerminalWorkspace').mockResolvedValueOnce(ROW)
    if (final === 'ok') {
      show.mockResolvedValueOnce(ROW)
    } else {
      show.mockRejectedValueOnce(new Error('workspace lookup failed'))
    }
    // The new terminal's own launcher and shell; the earlier worker's never reach this prompt.
    vi.spyOn(runtime, 'getTerminalOrchestrationCliTarget').mockReturnValue({
      cliCommand: 'orca-ide',
      runsOnNativeWindows: false
    })
    vi.spyOn(runtime, 'getOrchestrationWorkspaceSelectorArgument').mockReturnValue(SELECTOR)
    return show
  }

  /** Places a fresh follow-up and delivers its prompt with the Task each path builds. */
  async function deliverFresh(path: 'started_fresh' | 'null_reopen', final: 'ok' | 'fail') {
    const { db, runtime, run, latest } = earlierWorker()
    const show = workspaceReads(runtime, final)
    const placement = await chooseWorkerFollowUpPlacement(runtime, db, latest, undefined, {
      admit: () => {},
      requested: () => {}
    })
    expect(placement).toMatchObject({ delivery: 'started_fresh', worktreeId: WORKTREE })
    const followUpSpec = 'Continue the change'
    // started_fresh: worker-start joins the earlier work into the follow-up Task's spec.
    // null reopen: the Task keeps its own spec and delivery appends the earlier work after it.
    const task = db.createTask({
      runId: run.id,
      spec:
        path === 'started_fresh' ? [followUpSpec, placement.earlierWork].join('\n\n') : followUpSpec
    })
    const taskSpec =
      path === 'started_fresh' ? task.spec : `${task.spec}\n\n${placement.earlierWork}`
    const { dispatch } = db.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions: { agent: 'claude' },
      creator: { kind: 'system' },
      maxDepth: 2
    })
    db.recordWorkerStage({
      dispatchId: dispatch.id,
      stage: 'input',
      worktreeId: placement.worktreeId,
      terminalHandle: 'term_fresh'
    })
    await deliverWorkerDispatchPreamble({
      runtime,
      db,
      structuredSession: null,
      terminalHandle: 'term_fresh',
      dispatchId: dispatch.id,
      dispatchDepth: 0,
      runId: run.id,
      taskId: task.id,
      taskSpec,
      coordinatorHandle: 'term_coord',
      devMode: false,
      requestId: 'req_1',
      launchedAgent: null
    })
    expect(show).toHaveBeenCalledTimes(2)
    expect(sent).toHaveLength(1)
    return sent[0]!
  }

  const count = (text: string, part: string) => text.split(part).length - 1

  it.each(['started_fresh', 'null_reopen'] as const)(
    '%s: delivers the receipt with a fallback, never a pointer to the missing block',
    async (path) => {
      const prompt = await deliverFresh(path, 'fail')
      expect(prompt).not.toContain('=== YOUR WORKSPACE ===')
      expect(prompt).not.toContain(FOLLOW_UP_ADOPT_POINTER)
      expect(prompt).toContain(`${RECEIPT} ${FOLLOW_UP_ADOPT_FALLBACK}`)
      expect(count(prompt, 'Its completion receipt:')).toBe(1)
      expect(count(prompt, FOLLOW_UP_ADOPT_FALLBACK)).toBe(1)
      // The rest of the task, and the reporting commands, still arrive.
      expect(prompt).toContain('Continue the change')
      expect(prompt).toContain('orca-ide orchestration send')
    }
  )

  it.each(['started_fresh', 'null_reopen'] as const)(
    '%s healthy control: the pointer and the block it names, for this terminal',
    async (path) => {
      const prompt = await deliverFresh(path, 'ok')
      expect(prompt).toContain('=== YOUR WORKSPACE ===')
      expect(prompt).toContain(
        `orca-ide worktree adopt --path "<your-worktree-path>" --parent-worktree ${SELECTOR}`
      )
      expect(prompt).toContain(`${RECEIPT} ${FOLLOW_UP_ADOPT_POINTER}`)
      expect(prompt).not.toContain(FOLLOW_UP_ADOPT_FALLBACK)
      expect(count(prompt, 'Its completion receipt:')).toBe(1)
      // The block precedes the Task it is pointed to from ("above").
      expect(prompt.indexOf('=== YOUR WORKSPACE ===')).toBeLessThan(prompt.indexOf('=== TASK ==='))
    }
  )
})
