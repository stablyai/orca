import { describe, expect, it } from 'vitest'
import type { HomeAgentEntry } from '../worktree/catalog/home-worktree-info'
import { buildAgentList, DEFAULT_AGENT_LIST_VIEW, type AgentListView } from './agent-list-model'
import {
  hostAgents,
  selectWaitingAgents,
  threadRowKey,
  type AgentListInput
} from './agent-list-rows'

const HOST = 'mac'
const NOW = 1_800_000_000_000

function entry(args: {
  paneKey: string
  status?: 'working' | 'waiting' | 'done'
  parentPaneKey?: string
  restoredParent?: true
  omitVerdict?: boolean
  unread?: boolean
  thread?: HomeAgentEntry['agent']['thread']
}): HomeAgentEntry {
  const sortAt = NOW - 60_000
  const status = args.status ?? 'done'
  return {
    worktreeId: 'repo:ws-1',
    workspaceName: 'ws-1',
    repo: 'orca',
    branch: 'main',
    agent: {
      paneKey: args.paneKey,
      parentPaneKey: args.parentPaneKey ?? null,
      ...(args.restoredParent ? { restoredParent: true as const } : {}),
      state: status,
      agentType: 'claude',
      prompt: args.paneKey,
      taskTitle: null,
      displayName: null,
      lastAssistantMessage: null,
      toolName: null,
      toolInput: null,
      interrupted: false,
      stateStartedAt: sortAt,
      updatedAt: sortAt,
      ...(args.thread ? { thread: args.thread } : {}),
      ...(args.omitVerdict
        ? {}
        : {
            activity: {
              listed: true as const,
              status,
              unread: args.unread ?? false,
              clearable: status === 'done',
              sortAt,
              title: args.paneKey,
              ...(args.parentPaneKey
                ? {
                    childOf: args.parentPaneKey,
                    ...(status === 'done' ? { foldedChild: true as const } : {})
                  }
                : {})
            }
          })
    }
  }
}

function inputOf(
  agents: readonly HomeAgentEntry[],
  pendingThreads?: AgentListInput['pendingThreads']
): AgentListInput {
  return {
    hosts: [{ id: HOST }],
    hostStates: { [HOST]: 'connected' },
    worktreeInfo: {
      [HOST]: { hostId: HOST, totalWorktrees: 1, activeCount: agents.length, agents }
    },
    now: NOW,
    ...(pendingThreads ? { pendingThreads } : {})
  }
}

function sectionPanes(
  input: AgentListInput,
  view: Partial<AgentListView>
): Record<string, string[]> {
  const { sections } = buildAgentList(input, {
    view: { ...DEFAULT_AGENT_LIST_VIEW, ...view },
    hostFilter: null,
    query: ''
  })
  return Object.fromEntries(
    sections.map((section) => [section.key, section.rows.map((row) => row.entry.agent.paneKey)])
  )
}

describe('restored-lineage thread placement', () => {
  it('moves a snoozed or done restored-lineage child out of open views and back when woken', () => {
    const coord = entry({
      paneKey: 'pane:coord',
      status: 'working',
      thread: { id: 'thread-coord', state: 'open', running: true }
    })
    const openChild = entry({
      paneKey: 'pane:restored',
      status: 'done',
      parentPaneKey: 'pane:coord',
      restoredParent: true,
      unread: true,
      thread: { id: 'thread-restored', state: 'open' }
    })

    // While both are open, restored lineage stays nested.
    expect(hostAgents(inputOf([coord, openChild]), HOST).roots).toHaveLength(1)

    // Snoozed with desktop verdict (childOf + foldedChild) moves to Snoozed across views and toggles.
    const snoozed = inputOf([
      coord,
      entry({
        paneKey: 'pane:restored',
        status: 'done',
        parentPaneKey: 'pane:coord',
        restoredParent: true,
        thread: { id: 'thread-restored', state: 'snoozed', snoozedUntil: NOW + 3_600_000 }
      })
    ])
    expect(sectionPanes(snoozed, { groupBy: 'status', showWorkers: true })).toEqual({
      working: ['pane:coord'],
      snoozed: ['pane:restored']
    })
    expect(sectionPanes(snoozed, { groupBy: 'status', showWorkers: false })).toEqual({
      working: ['pane:coord'],
      snoozed: ['pane:restored']
    })
    expect(sectionPanes(snoozed, { groupBy: 'none', showWorkers: true })).toEqual({
      recent: ['pane:coord'],
      snoozed: ['pane:restored']
    })

    // Pending snooze/done moves it immediately and clears unread; pre-verdict raw lineage matches.
    const key = threadRowKey(HOST, undefined, 'thread-restored')
    const pendingSnooze = inputOf([coord, openChild], {
      [key]: { state: 'snoozed', until: NOW + 60_000 }
    })
    expect(
      hostAgents(pendingSnooze, HOST).roots.find(
        (row) => row.entry.agent.paneKey === 'pane:restored'
      )
    ).toMatchObject({ place: 'snoozed', depth: 0, unread: false })
    expect(
      sectionPanes(inputOf([coord, openChild], { [key]: { state: 'done', doneAt: NOW } }), {
        groupBy: 'status'
      })
    ).toEqual({ working: ['pane:coord'], 'thread-done': ['pane:restored'] })

    const preVerdict = inputOf([
      entry({
        paneKey: 'pane:coord',
        status: 'working',
        omitVerdict: true,
        thread: { id: 'thread-coord', state: 'open', running: true }
      }),
      entry({
        paneKey: 'pane:restored',
        status: 'waiting',
        omitVerdict: true,
        parentPaneKey: 'pane:coord',
        restoredParent: true,
        thread: { id: 'thread-restored', state: 'snoozed', snoozedUntil: NOW + 3_600_000 }
      })
    ])
    expect(sectionPanes(preVerdict, { groupBy: 'status' })).toEqual({
      working: ['pane:coord'],
      snoozed: ['pane:restored']
    })
    expect(selectWaitingAgents(preVerdict)).toEqual([])

    // Expired snooze (woke) leaves Snoozed and surfaces even with workers hidden or collapsed.
    const woke = inputOf([
      coord,
      entry({
        paneKey: 'pane:restored',
        status: 'done',
        parentPaneKey: 'pane:coord',
        restoredParent: true,
        thread: {
          id: 'thread-restored',
          state: 'snoozed',
          snoozedUntil: NOW - 1_000,
          snoozedForMs: 0
        }
      })
    ])
    expect(sectionPanes(woke, { groupBy: 'status', showWorkers: false })).toEqual({
      working: ['pane:coord'],
      done: ['pane:restored']
    })
    expect(sectionPanes(woke, { groupBy: 'none', showWorkers: true })).toEqual({
      recent: ['pane:restored', 'pane:coord']
    })
  })

  it('keeps active workers on their coordinator’s place while detaching independent restored threads', () => {
    const snoozedCoord = entry({
      paneKey: 'pane:coord',
      status: 'done',
      thread: { id: 'thread-coord', state: 'snoozed', snoozedUntil: NOW + 3_600_000 }
    })
    const activeWorker = entry({
      paneKey: 'pane:worker',
      status: 'working',
      parentPaneKey: 'pane:coord'
    })
    const openRestored = entry({
      paneKey: 'pane:open-restored',
      status: 'done',
      parentPaneKey: 'pane:coord',
      restoredParent: true,
      thread: { id: 'thread-open', state: 'open' }
    })
    const input = inputOf([snoozedCoord, activeWorker, openRestored])

    // Both showWorkers toggles agree for the detached open restored thread, while activeWorker stays snoozed.
    expect(sectionPanes(input, { groupBy: 'status', showWorkers: true })).toEqual({
      done: ['pane:open-restored'],
      snoozed: ['pane:coord']
    })
    expect(sectionPanes(input, { groupBy: 'status', showWorkers: false })).toEqual({
      done: ['pane:open-restored'],
      snoozed: ['pane:coord', 'pane:worker']
    })
    const coordRow = hostAgents(input, HOST).roots.find(
      (row) => row.entry.agent.paneKey === 'pane:coord'
    )
    expect(coordRow?.workers.map((row) => [row.entry.agent.paneKey, row.place])).toEqual([
      ['pane:worker', 'snoozed']
    ])

    // A snoozed restored child carries its own active worker with it instead of leaving it under the open grandparent.
    const nested = hostAgents(
      inputOf([
        entry({
          paneKey: 'pane:gp',
          status: 'working',
          thread: { id: 'thread-gp', state: 'open', running: true }
        }),
        entry({
          paneKey: 'pane:mid',
          status: 'done',
          parentPaneKey: 'pane:gp',
          restoredParent: true,
          thread: { id: 'thread-mid', state: 'snoozed', snoozedUntil: NOW + 3_600_000 }
        }),
        entry({ paneKey: 'pane:leaf', status: 'working', parentPaneKey: 'pane:mid' })
      ]),
      HOST
    )
    expect(nested.roots.find((row) => row.entry.agent.paneKey === 'pane:gp')?.workers).toEqual([])
    expect(
      nested.roots
        .find((row) => row.entry.agent.paneKey === 'pane:mid')
        ?.workers.map((row) => [row.entry.agent.paneKey, row.depth, row.place])
    ).toEqual([['pane:leaf', 1, 'snoozed']])
  })
})
