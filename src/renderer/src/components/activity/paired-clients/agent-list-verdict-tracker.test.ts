import { describe, expect, it } from 'vitest'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext,
  AgentStatusState
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentListVerdict } from '../../../../../shared/agent-status/presentation/agent-list-status'
import type { AgentPaneThread, ActivityLiveAgentState } from '../threads/activity-thread-types'
import {
  BASE_NOW,
  makeRepo,
  makeStatusEntry,
  makeTerminalTab,
  makeWorktree
} from '../threads/activity-thread-projection.test-fixture'
import {
  createAgentListVerdictTracker,
  type AgentListVerdictSources
} from './agent-list-verdict-tracker'

const worktree = makeWorktree('repo-1::/wt/1', 'repo-1', 'main')
const repo = makeRepo('repo-1', 'Repo 1')

/** A complete, freshly built thread, as the projection hands the tracker. */
function thread(
  paneKey: string,
  {
    state = 'done',
    live = null,
    orchestration
  }: {
    state?: AgentStatusState
    live?: ActivityLiveAgentState | null
    orchestration?: AgentStatusOrchestrationContext
  } = {}
): AgentPaneThread {
  const tab = makeTerminalTab(`tab-${paneKey}`, worktree.id, paneKey)
  const entry: AgentStatusEntry = makeStatusEntry(paneKey, {
    state,
    stateStartedAt: BASE_NOW - 1_000,
    terminalHandle: `h-${paneKey}`,
    ...(orchestration ? { orchestration } : {})
  })
  const latestEvent = {
    id: `${paneKey}:${state}`,
    state,
    timestamp: entry.stateStartedAt,
    observedAt: entry.stateStartedAt,
    worktree,
    repo,
    entry,
    tab,
    agentType: entry.agentType ?? 'claude',
    agentAlive: true,
    unread: true
  }
  return {
    paneKey,
    paneTitle: paneKey,
    worktree,
    repo,
    tab,
    agentType: latestEvent.agentType,
    currentAgentState: live,
    currentAgentEntry: live ? entry : null,
    paneEntry: entry,
    responsePreview: '',
    latestTimestamp: entry.stateStartedAt,
    latestEvent,
    events: [latestEvent],
    unread: true
  }
}

function sources(threads: AgentPaneThread[]): AgentListVerdictSources {
  const byKey = new Map(threads.map((t) => [t.paneKey, t]))
  return {
    threads,
    thread: (paneKey) => byKey.get(paneKey),
    statuses: new Map(threads.map((t) => [t.paneKey, t.paneEntry!])),
    acknowledgedAt: {}
  }
}

/** Collects incrementally, then checks the result against a cold tracker over the same threads. */
function step(
  tracker: ReturnType<typeof createAgentListVerdictTracker>,
  threads: AgentPaneThread[],
  marked: string[]
) {
  tracker.markPanes(marked)
  const next = sources(threads)
  tracker.collect(next)
  const cold = createAgentListVerdictTracker()
  cold.collect(next)
  expect(tracker.snapshot()).toEqual(cold.snapshot())
  return tracker.snapshot()
}

const fold = (verdicts: Record<string, AgentListVerdict>, paneKey: string) => {
  const verdict = verdicts[paneKey]
  if (!verdict?.listed) {
    throw new Error(`${paneKey} is not listed`)
  }
  return { folded: verdict.foldedChild === true, childOf: verdict.childOf, unread: verdict.unread }
}

const namesGone = { taskId: 't', dispatchId: 'd', parentPaneKey: 'gone' }

describe('agent list verdicts: a finished worker whose coordinator is gone', () => {
  it('folds it without a parent and keeps it unread', () => {
    const tracker = createAgentListVerdictTracker()
    const verdicts = step(tracker, [thread('w', { orchestration: namesGone })], [])
    expect(fold(verdicts, 'w')).toEqual({ folded: true, childOf: undefined, unread: true })
  })

  it('folds it when its turn finishes, with no lineage change', () => {
    const tracker = createAgentListVerdictTracker()
    let verdicts = step(
      tracker,
      [thread('w', { state: 'working', live: 'working', orchestration: namesGone })],
      []
    )
    expect(fold(verdicts, 'w').folded).toBe(false)
    verdicts = step(tracker, [thread('w', { orchestration: namesGone })], ['w'])
    expect(fold(verdicts, 'w')).toEqual({ folded: true, childOf: undefined, unread: true })
  })

  it('keeps both panes of a two-pane cycle unfolded', () => {
    const tracker = createAgentListVerdictTracker()
    const verdicts = step(
      tracker,
      [
        thread('a', { orchestration: { taskId: 't', dispatchId: 'a', parentPaneKey: 'b' } }),
        thread('b', { orchestration: { taskId: 't', dispatchId: 'b', parentPaneKey: 'a' } })
      ],
      []
    )
    expect(fold(verdicts, 'a').folded).toBe(false)
    expect(fold(verdicts, 'b').folded).toBe(false)
  })

  it('keeps a worker folded, without its parent, after its coordinator closes', () => {
    const tracker = createAgentListVerdictTracker()
    const w = thread('w', { orchestration: { taskId: 't', dispatchId: 'd', parentPaneKey: 'c' } })
    let verdicts = step(tracker, [thread('c'), w], [])
    expect(fold(verdicts, 'w')).toEqual({ folded: true, childOf: 'c', unread: true })
    verdicts = step(tracker, [w], ['c'])
    expect(fold(verdicts, 'w')).toEqual({ folded: true, childOf: undefined, unread: true })
  })

  it('unfolds when its named parent arrives to close a cycle, and folds again when it leaves', () => {
    const tracker = createAgentListVerdictTracker()
    const a = thread('a', { orchestration: { taskId: 't', dispatchId: 'a', parentPaneKey: 'b' } })
    const b = thread('b', { orchestration: { taskId: 't', dispatchId: 'b', parentPaneKey: 'a' } })
    let verdicts = step(tracker, [a], [])
    expect(fold(verdicts, 'a').folded).toBe(true)
    verdicts = step(tracker, [a, b], ['b'])
    expect(fold(verdicts, 'a')).toEqual({ folded: false, childOf: undefined, unread: true })
    verdicts = step(tracker, [a], ['b'])
    expect(fold(verdicts, 'a')).toEqual({ folded: true, childOf: undefined, unread: true })
  })

  it('keeps a stale working worker over an older finished turn listed', () => {
    const tracker = createAgentListVerdictTracker()
    const stale = thread('w', { state: 'working', orchestration: namesGone })
    const done = thread('w', { orchestration: namesGone })
    const verdicts = step(
      tracker,
      [{ ...stale, latestEvent: done.latestEvent, events: done.events }],
      []
    )
    expect(fold(verdicts, 'w').folded).toBe(false)
  })
})
