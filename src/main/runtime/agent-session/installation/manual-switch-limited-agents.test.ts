import {
  setup,
  query,
  taskFor,
  prepareSwitch,
  dispatchScenarios
} from './manual-switch-limited-agents.test-fixture'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'
import type { OwnedMobileTerminalCreateOptions } from '../../terminal/launch/mobile-terminal-create'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../orchestration/db/root-dispatch-test-fixture'
import { readWorkingTurnAfterSequence } from '../../orchestration/db/worker-presence/worker-presence-store'
import {
  createRuntime,
  PANE_KEY,
  TAB_ID,
  LEAF_ID,
  PTY_ID,
  WORKTREE_ID,
  TERMINAL_HANDLE
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { beforeEach, expect, it, vi } from 'vitest'
import { makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import { usageLimitedAgents } from './manual-switch-limited-agents'

beforeEach(prepareSwitch)

it.each(dispatchScenarios)(
  'keeps dispatch ownership and reports only failed worker continuations during %s',
  async (scenario) => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'codex' })
      const auto = scenario === 'auto-refused'
      const { panes } = setup(auto, runtime)
      const processIncarnation = `${PTY_ID}:mailbox-incarnation`
      const session = { key: 'session_id', id: 'one' } as const
      panes.splice(0, panes.length, {
        agent: 'codex',
        paneKey: PANE_KEY,
        pty: runtime['ptysById'].get(PTY_ID)!,
        session
      })
      const start = (paneKey: string, handle: string, process: string) => {
        const taskId = taskFor(db).id
        if (scenario === 'direct') {
          return createRootDispatch(db, taskId, handle, paneKey, undefined, process).id
        }
        const {
          dispatch: { id: dispatchId }
        } = db.createStartingWorkerDispatch({
          taskId,
          creator: { kind: 'system' },
          maxDepth: 10,
          startOptions: { topology: 'current', agent: 'codex' }
        })
        db.prepareStartingWorkerAuthority({
          dispatchId,
          handle,
          paneKey,
          processIncarnation: process,
          worktreeId: WORKTREE_ID,
          setupState: 'not_applicable',
          effects: [],
          terminalOwnership: 'created'
        })
        db.markWorkerDispatchReady(dispatchId)
        if (scenario !== 'missing') {
          db.db
            .prepare(
              'UPDATE worker_terminal_resources SET resume_session = ? WHERE owner_dispatch_id = ?'
            )
            .run(
              JSON.stringify({ agent: 'codex', providerSession: session, connectionId: null }),
              dispatchId
            )
        }
        return dispatchId
      }
      const dispatchId = start(PANE_KEY, TERMINAL_HANDLE, processIncarnation)
      const resume = runtime.restartResume
      const prompts: string[] = []
      const unrelated = scenario === 'held' ? 100 : 0
      let visits = 0
      for (let i = 0; i < unrelated; i++) {
        const pane = `tab_${i}:leaf_${i}`
        const id = start(pane, `term_other_${i}`, `other-${i}:old`)
        const release = resume.holdAcrossPaneRestart(id, pane, `other-${i}:old`, vi.fn())!
        db.onClose(release)
        const worker = resume['held'].get(id)!
        const inPlace = worker.inPlace
        Object.defineProperty(worker, 'inPlace', {
          get() {
            visits++
            return inPlace
          }
        })
      }
      const waiting = scenario.startsWith('waiting-')
      const wait = new AbortController()
      const exits: string[] = []
      const controller = runtime['ptyController']!
      controller.prepareCodexAccountRestart = async ({ beforeStop, stop }) => {
        beforeStop?.()
        await stop()
        return { release: () => {}, keptOldAccount: scenario === 'fallback' }
      }
      controller.stopAndWait = async (id) => {
        exits.push(id)
        await runtime.onPtyExit(id, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
        vi.mocked(runtime.agentTransitions.latestRow).mockReturnValue(null)
        wait.abort()
        return true
      }
      Object.assign(runtime, {
        resolveTerminalWorkspaceLaunchScope: async () => ({}),
        resolveMobileSessionResumeCommand: async () => ({ command: 'codex resume one' }),
        isProviderSessionLiveInAnotherPane: async () => false,
        captureAgentRestartHistorySeed: async () => {
          if (scenario === 'stop') {
            db.beginWorkerStop(dispatchId, runtime.getRuntimeId())
          }
          return { busy: false }
        },
        deliverStartupFollowup: async (
          _handle: string,
          followup: NonNullable<OwnedMobileTerminalCreateOptions['startupFollowup']>
        ) => {
          if (scenario === 'stop-after-bind') {
            db.beginWorkerStop(dispatchId, runtime.getRuntimeId())
            return false
          }
          if (scenario === 'reassign-after-bind') {
            db.completeDispatch(dispatchId)
            start(PANE_KEY, _handle, 'pty-new:inc-new')
            return false
          }
          followup.assertBeforePromptWrite?.()
          if (scenario === 'closed-refused') {
            db.close()
          }
          if (scenario.endsWith('refused')) {
            return false
          }
          prompts.push(followup.prompt)
          return true
        },
        createRuntimeOwnedMobileSessionTerminal: async (
          _home: string,
          _active: boolean,
          _surface: unknown,
          opts: OwnedMobileTerminalCreateOptions
        ) => {
          if (scenario === 'spawn-failed') {
            throw new Error('spawn failed')
          }
          opts.onPtySpawnDispatched?.()
          const ptyId = 'pty-new'
          const incarnationId = 'inc-new'
          const pane = { tabId: TAB_ID, leafId: LEAF_ID }
          registerBoundPty(runtime, ptyId, WORKTREE_ID, null, {
            ...pane,
            incarnationId,
            agentLaunchAuthority: { launchToken: 'launch-new', launchAgent: 'codex' }
          })
          await runtime.syncWindowGraph(1, {
            tabs: [
              {
                tabId: TAB_ID,
                worktreeId: WORKTREE_ID,
                title: 'Codex',
                activeLeafId: LEAF_ID,
                layout: null
              }
            ],
            leaves: [{ ...pane, worktreeId: WORKTREE_ID, paneRuntimeId: 1, ptyId }]
          })
          const terminal = {
            handle: runtime.getTerminalHandleForPaneKey(PANE_KEY)!,
            ptyId,
            incarnationId,
            worktreeId: WORKTREE_ID,
            title: null
          }
          opts.onPtyCreated?.(ptyId, terminal)
          runtime['deliverTerminalStartupFollowup'](
            terminal,
            { startupFollowup: opts.startupFollowup },
            false
          )
          resume.observePaneAgents([{ paneKey: PANE_KEY, sessionId: session.id }])
          return { tab: { status: 'ready', ptyId } }
        }
      })
      expect(resume['held'].size).toBe(unrelated)
      const subjects = () => db.db.prepare('SELECT subject FROM messages ORDER BY sequence').all()
      const limit = 'Worker hit its usage limit'
      const priorSubjects =
        scenario === 'stopped-accepted' ? [{ subject: 'Progress before stop' }] : []
      if (scenario === 'stopped-accepted') {
        const runId = db.getDispatchContextById(dispatchId)!.run_id
        const readRow = vi.mocked(runtime.agentTransitions.latestRow)
        const readLimitedRow = readRow.getMockImplementation()!
        const stops = runtime.terminalWorkerTurnStops
        const change = {
          paneKey: PANE_KEY,
          workspace: { worktreeId: WORKTREE_ID, sshHostId: null }
        }
        const row = { agentType: 'codex' as const, paneKey: PANE_KEY, mainAgent: undefined }
        readRow.mockReturnValue(makeRow({ ...row, state: 'working' }))
        stops.observe({ ...change, kind: 'seeded', phase: 'working', at: 70 })
        db.insertMessage({
          from: TERMINAL_HANDLE,
          to: `run:${runId}`,
          subject: 'Progress before stop',
          type: 'status',
          runId
        })
        expect(readWorkingTurnAfterSequence(db, dispatchId)).toBe(0)
        readRow.mockReturnValue(makeRow({ ...row, state: 'done', interrupted: true }))
        stops.observe({
          ...change,
          kind: 'moved',
          from: 'working',
          to: 'rest',
          at: 80,
          transition: null
        })
        expect(readWorkingTurnAfterSequence(db, dispatchId)).toBe(1)
        readRow.mockImplementation(readLimitedRow)
        stops.observe({
          ...change,
          kind: 'moved',
          from: 'rest',
          to: 'working',
          at: 90,
          transition: 'prompt-submitted'
        })
        expect(readWorkingTurnAfterSequence(db, dispatchId)).toBe(1)
      }
      if (waiting) {
        void runtime['messageWaiters'].wait(`dispatch:${dispatchId}`, { signal: wait.signal })
      }
      await runtime.terminalWorkerTurnStops.reportRestingPane(PANE_KEY, true)
      expect(subjects()).toEqual(waiting ? [] : [...priorSubjects, { subject: limit }])
      const offer = await usageLimitedAgents(runtime, query)
      if (scenario === 'reassigned') {
        db.completeDispatch(dispatchId)
        start(PANE_KEY, TERMINAL_HANDLE, processIncarnation)
      }
      await usageLimitedAgents(runtime, query, {
        switchedAt: 200,
        cutIds: auto ? undefined : offer.agents.map((a) => a.cutId)
      })
      const replaced = !['stop', 'direct', 'missing', 'reassigned'].includes(scenario)
      expect(exits).toEqual(replaced ? [PTY_ID] : [])
      if (scenario === 'closed-refused') {
        expect(db.isClosed).toBe(true)
        return
      }
      const refused = scenario.endsWith('refused') || scenario === 'fallback'
      const extra =
        scenario === 'spawn-failed'
          ? ['Worker exited without reporting']
          : refused && !waiting
            ? [limit]
            : []
      expect(subjects()).toEqual([
        ...priorSubjects,
        ...[limit, ...extra].map((subject) => ({ subject }))
      ])
      expect(offer.agents).toHaveLength(auto || ['direct', 'missing'].includes(scenario) ? 0 : 1)
      expect(visits).toBe(0)
      const accepted = ['held', 'waiting-accepted', 'stopped-accepted'].includes(scenario)
      expect(prompts.map((p) => p.split(' ')[0])).toEqual(accepted ? ['Continue'] : [])
      if (accepted || refused) {
        expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
        expect(db.getDispatchContextById(dispatchId)?.process_incarnation).toBe('pty-new:inc-new')
      }
      if (!exits.length) {
        await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
      }
      if (scenario === 'stop') {
        expect(db.getWorkerDispatch(dispatchId)?.state).toBe('stopped')
      }
    } finally {
      if (!db.isClosed) {
        db.close()
      }
    }
  }
)
