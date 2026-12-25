import { expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import {
  LEAF_A,
  LEAF_B,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../../terminal/layout/main-owned-workspace-runtime-fixture'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import { AutomationRunMarks } from './automation-run-marks'

const PANE = `${TAB_ID}:${LEAF_A}`

/** A run on main's real layout; only agent status and orchestration are given. */
async function startRun(run: { terminalPaneKey?: string; chatSessionId?: string }) {
  const { runtime } = await setupMainOwnedWorkspace({ split: true })
  await runtime.applyLayoutCommand({
    type: 'openAgentSessionTab',
    workspace: WORKTREE_ID,
    tabId: 'tab-chat',
    sessionId: 'chat-1',
    agent: 'claude'
  })
  const paneKey = run.chatSessionId ? chatPaneKey(run.chatSessionId) : PANE
  const tabOf = (tabId: string) =>
    startedMainTerminalSurfaces(runtime)?.ownedTabOf(WORKTREE_ID, tabId)
  const statuses = new Map<string, AgentStatusIpcPayload>()
  const workers: Record<string, AgentStatusOrchestrationContext> = {}
  const unread = new Set<string>()
  const saving = { asked: 0, done: Promise.resolve() }
  const marks = new AutomationRunMarks({
    tabOf: (_workspace, tabId) => tabOf(tabId),
    statusesOf: (pane) => [statuses.get(pane) ?? []].flat(),
    orchestration: () => workers,
    hasUnreadMail: (mailbox) => unread.has(mailbox),
    applyLayoutCommand: async (command) => {
      saving.asked += 1
      await saving.done
      return runtime.applyLayoutCommand(command)
    }
  })
  await marks.start({ workspaceId: WORKTREE_ID, ...run })
  const mark = () => tabOf(run.chatSessionId ? 'tab-chat' : TAB_ID)?.automationRun
  const report = async (
    state: AgentStatusIpcPayload['state'],
    more: Partial<AgentStatusIpcPayload> & { session?: string } = {}
  ) => {
    const { session = 'session-a', ...fields } = more
    statuses.set(paneKey, {
      paneKey,
      worktreeId: WORKTREE_ID,
      state,
      prompt: 'Run',
      connectionId: null,
      receivedAt: 1,
      stateStartedAt: 1,
      ...(run.chatSessionId ? {} : { providerSession: { key: 'session_id', id: session } }),
      ...fields
    })
    await marks.observe(paneKey)
    return mark()
  }
  return { marks, mark, report, workers, unread, saving }
}

it.each([
  ['terminal', { terminalPaneKey: PANE }, LEAF_A],
  ['chat', { chatSessionId: 'chat-1' }, 'chat-1']
])('keeps on the tab of a %s run that its work is over, until its next turn', async (...args) => {
  const [, run, pane] = args
  const { mark, report } = await startRun(run)
  expect(mark()).toEqual({ pane })
  for (const state of ['working', 'waiting', 'blocked'] as const) {
    expect(await report(state)).toEqual({ pane })
  }
  expect(
    await report('done', { mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 1 } })
  ).toEqual({ pane, over: true })
  expect(await report('done', { sessionBoundary: true, hasEarlierTurns: true })).toEqual({
    pane,
    over: true
  })
  expect(await report('working')).toBeUndefined()
  expect(await report('done')).toBeUndefined()
})

it('does not take an agent that only started or was only restored for a finished one', async () => {
  const { report } = await startRun({ terminalPaneKey: PANE })
  expect(await report('done', { sessionBoundary: true })).toEqual({ pane: LEAF_A })
  expect(await report('done', { restoredUnconfirmed: true })).toEqual({ pane: LEAF_A })
})

it('is not over while its Orca workers run or their report is unread', async () => {
  const { marks, mark, report, workers, unread } = await startRun({ terminalPaneKey: PANE })
  const worker = { taskId: 't', dispatchId: 'd', orchestrationRunId: 'r', parentPaneKey: PANE }
  await report('working')
  workers.worker = { ...worker, dispatchStatus: 'dispatched' }
  expect(await report('done')).toEqual({ pane: LEAF_A })

  workers.worker = { ...worker, dispatchStatus: 'completed' }
  unread.add('run:r')
  await marks.workersChanged()
  expect(mark()).toEqual({ pane: LEAF_A })
  // The report wakes the run, which is still its own work.
  expect(await report('working')).toEqual({ pane: LEAF_A })
  unread.clear()
  expect(await report('done')).toEqual({ pane: LEAF_A, over: true })
})

it('is over once its last worker is stopped without waking it', async () => {
  const { marks, mark, report, workers } = await startRun({ terminalPaneKey: PANE })
  const worker = { taskId: 't', dispatchId: 'd', parentPaneKey: PANE }
  workers.worker = { ...worker, dispatchStatus: 'dispatched' }
  workers.other = { ...worker, parentPaneKey: `${TAB_ID}:${LEAF_B}` }
  await report('done')
  workers.worker = { ...worker, dispatchStatus: 'failed' }
  await marks.workersChanged()
  expect(mark()).toEqual({ pane: LEAF_A, over: true })
})

it('lets go of a pane where the person starts another conversation during the run', async () => {
  const { report } = await startRun({ terminalPaneKey: PANE })
  await report('working')
  // A compacted or resumed conversation is still the run's.
  expect(
    await report('done', { session: 'session-b', sessionBoundary: true, hasEarlierTurns: true })
  ).toEqual({ pane: LEAF_A })
  expect(await report('working', { session: 'session-b' })).toEqual({ pane: LEAF_A })
  expect(await report('done', { session: 'session-c', sessionBoundary: true })).toBeUndefined()
  expect(await report('done', { session: 'session-c' })).toBeUndefined()
})

it('sees a turn that starts while the end of the last one is being saved', async () => {
  const { mark, report, saving } = await startRun({ terminalPaneKey: PANE })
  await report('working')
  let save = () => {}
  saving.done = new Promise((resolve) => (save = resolve))
  const asked = saving.asked
  const ended = report('done')
  await vi.waitFor(() => expect(saving.asked).toBe(asked + 1))
  const next = report('working')
  save()
  await Promise.all([ended, next])
  expect(mark()).toBeUndefined()
})
