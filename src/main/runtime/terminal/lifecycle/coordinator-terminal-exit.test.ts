import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { getQuestionTaker } from '../../orchestration/db/messages/mail-taker'
import { dropReaderlessRunQuestions } from '../../orchestration/db/questions/readerless-run-questions'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { collectLeafIds } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'

const LEAF = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const PANE = `tab_c:${LEAF}`
const OTHER_LEAF = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const SIBLING_LEAF = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'

describe("a Run whose coordinator's terminal ended", () => {
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let runId: string
  let dispatchId: string

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    let session = getDefaultWorkspaceSession()
    const store = withDurableRuntimeStore({
      getWorkspaceSession: () => session,
      setWorkspaceSession: (next: WorkspaceSessionState) => {
        session = next
      },
      getSettings: () => ({}),
      flushOrThrow: () => undefined
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method a terminal exit reaches.
    runtime = new OrcaRuntimeService(store as never)
    runtime.setOrchestrationDb(db)
    registerBoundPty(runtime, 'pty-c', 'wt', null, {
      tabId: 'tab_c',
      leafId: LEAF,
      terminalHandle: 'term_c'
    })
    runId = db.createRun({
      objective: 'o',
      coordinatorHandle: 'term_c',
      coordinatorPaneKey: PANE,
      coordinatorOrcaSessionId: null
    }).id
    const task = db.createTask({ spec: 'w', runId })
    dispatchId = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    }).dispatch.id
    db.markWorkerDispatchReady(dispatchId)
  })
  afterEach(() => db.close())

  /** As ask admission does. */
  function ask(): string {
    const { message } = db.createQuestion({
      runId,
      dispatchId,
      askerHandle: 'term_w',
      question: 'Red or blue?'
    })
    dropReaderlessRunQuestions(db, runId)
    return message.id
  }

  it('tells the open ask and every later one that no one will read it', async () => {
    const open = ask()
    expect(getQuestionTaker(db, open)).toBeNull()

    await runtime.onPtyExit('pty-c', 0)

    expect(getQuestionTaker(db, open)).toBe('dropped:no-reader')
    expect(getQuestionTaker(db, ask())).toBe('dropped:no-reader')
    // Still unread, so a coordinator that takes the Run over can answer it.
    expect(db.getQuestionRaw(open)?.status).toBe('pending')
  })

  it('keeps its coordinator through a restart in place', async () => {
    runtime.intentionalPtyStops.mark('pty-c', 'replaced', null)
    await runtime.onPtyExit('pty-c', 0)
    expect(getQuestionTaker(db, ask())).toBeNull()
  })

  it('reads again once run-use binds the Run to a new terminal', async () => {
    await runtime.onPtyExit('pty-c', 0)
    expect(getQuestionTaker(db, ask())).toBe('dropped:no-reader')
    db.bindRun({ runId, coordinatorHandle: 'term_n', coordinatorPaneKey: `tab_n:${OTHER_LEAF}` })
    expect(getQuestionTaker(db, ask())).toBeNull()
  })

  describe('replaced by a chat that continues its conversation', () => {
    const CONVERSATION = '4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37'
    const CHAT = testOrcaSessionId('7e3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')
    const coordinator = () => {
      const run = db.getRun(runId)
      return [run?.coordinator_pane_key, run?.coordinator_orca_session_id]
    }

    beforeEach(() => {
      vi.useFakeTimers()
      vi.spyOn(runtime, 'getAgentProviderSessionRows').mockReturnValue([
        {
          paneKey: PANE,
          connectionId: null,
          agentType: 'claude',
          state: 'done',
          prompt: '',
          receivedAt: 1,
          stateStartedAt: 1,
          providerSession: { key: 'session_id', id: CONVERSATION }
        }
      ])
      runtime.coordinatorPanes.expectReplacementChat('claude', CONVERSATION, [PANE])
    })
    afterEach(() => vi.useRealTimers())

    it('hands its Run and open ask to that chat, with no moment without a reader', async () => {
      const open = ask()
      await runtime.onPtyExit('pty-c', 0)
      expect(getQuestionTaker(db, open)).toBeNull()

      runtime.coordinatorPanes.handOverToChat(CONVERSATION, CHAT)
      await vi.advanceTimersByTimeAsync(60_000)

      expect(coordinator()).toEqual([null, CHAT])
      expect(getQuestionTaker(db, open)).toBeNull()
    })

    it('retires the Run when no chat follows', async () => {
      const open = ask()
      await runtime.onPtyExit('pty-c', 0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(coordinator()).toEqual([null, null])
      expect(getQuestionTaker(db, open)).toBe('dropped:no-reader')
    })

    it('leaves the Run with a terminal that still runs, or with who took it meanwhile', async () => {
      runtime.coordinatorPanes.handOverToChat(CONVERSATION, CHAT)
      expect(coordinator()).toEqual([PANE, null])

      await runtime.onPtyExit('pty-c', 0)
      const taken = `tab_n:${OTHER_LEAF}`
      db.bindRun({ runId, coordinatorHandle: 'term_n', coordinatorPaneKey: taken })
      runtime.coordinatorPanes.handOverToChat(CONVERSATION, CHAT)
      expect(coordinator()).toEqual([taken, null])
    })
  })

  /** Closes slept tab_s from the window; `moved` also keeps its leaf in another tab, as a move does. */
  async function closeSleptTab(
    moved: boolean,
    sleptTerminal = false,
    onlyPane = false
  ): Promise<string> {
    const leaf = { type: 'leaf' as const, leafId: OTHER_LEAF }
    const sibling = { type: 'leaf' as const, leafId: SIBLING_LEAF }
    const root = onlyPane
      ? { type: 'split' as const, direction: 'vertical' as const, first: leaf, second: sibling }
      : leaf
    const layout = { root, activeLeafId: OTHER_LEAF, expandedLeafId: null }
    let session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        wt: [
          {
            id: 'tab_s',
            ptyId: null,
            worktreeId: 'wt',
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      terminalLayoutsByTabId: { tab_s: layout, ...(moved ? { tab_m: layout } : {}) }
    }
    const store = withDurableRuntimeStore({
      getWorkspaceSession: () => session,
      setWorkspaceSession: (next: WorkspaceSessionState) => {
        session = next
      },
      getSettings: () => ({}),
      flushOrThrow: () => undefined
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method a renderer close reaches.
    const window = new OrcaRuntimeService(store as never)
    window.setOrchestrationDb(db)
    db.bindRun({ runId, coordinatorHandle: null, coordinatorPaneKey: `tab_s:${OTHER_LEAF}` })
    if (sleptTerminal) {
      // Slept in place: its record and pane stay, disconnected, and the sleep keeps its Runs.
      registerBoundPty(window, 'pty-s', 'wt', null, { tabId: 'tab_s', leafId: OTHER_LEAF })
      window.intentionalPtyStops.mark('pty-s', 'reversible', null)
      await window.onPtyExit('pty-s', 0)
    }
    const open = ask()
    expect(getQuestionTaker(db, open)).toBeNull()
    await window.closeTerminalSurfaceFromRenderer({
      worktreeId: 'wt',
      target: onlyPane
        ? { kind: 'pane', tabId: 'tab_s', leafId: OTHER_LEAF }
        : { kind: 'tab', tabId: 'tab_s' },
      reason: 'user'
    })
    expect(collectLeafIds(session.terminalLayoutsByTabId.tab_s?.root)).not.toContain(OTHER_LEAF)
    return open
  }

  it('retires a slept coordinator tab closed without waking, which ends no terminal', async () => {
    expect(getQuestionTaker(db, await closeSleptTab(false))).toBe('dropped:no-reader')
  })

  it('retires a split pane closed while its terminal sleeps there', async () => {
    expect(getQuestionTaker(db, await closeSleptTab(false, true, true))).toBe('dropped:no-reader')
  })

  it('keeps a Run whose pane moved to another tab before its old tab closed', async () => {
    expect(getQuestionTaker(db, await closeSleptTab(true))).toBeNull()
  })
})
