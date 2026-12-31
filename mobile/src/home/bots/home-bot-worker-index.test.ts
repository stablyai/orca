import { describe, expect, it } from 'vitest'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { AgentListInput, AgentListRow } from '../../agents/agent-list-rows'
import { hostBotsKey } from '../../bots/core/host-bots-read'
import type { HomeBotFolderSource } from './home-bot-folders'
import type { HomeBotRow } from './home-bot-row-views'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { indexActiveWorkersByBotKey, indexAllWorkersByBotKey } from './home-bot-buckets'

function makeBotRow(overrides: Partial<HomeBotRow> & { id: string }): HomeBotRow {
  const { id, ...rest } = overrides
  return {
    kind: 'bot',
    key: `${hostBotsKey('host1')}\nbot:${id}`,
    placeKey: hostBotsKey('host1'),
    computerKey: hostBotsKey('host1'),
    pairedHostId: 'host1',
    executionHost: LOCAL_EXECUTION_HOST_ID,
    hostLabel: 'Primary host',
    title: `Bot ${id}`,
    preview: `Preview ${id}`,
    age: '1m',
    unread: false,
    needsYou: 0,
    activityAt: 1000,
    bot: {
      id,
      name: `Bot ${id}`,
      folderWorkspaceId: `home-${id}`,
      paused: false,
      chatSessionId: `chat-${id}`
    } as Extract<HomeBotRow, { kind: 'bot' }>['bot'],
    dot: 'active',
    line: null,
    asking: false,
    ...rest
  } as HomeBotRow
}

function makeAgentRow(params: {
  key: string
  hostId?: string
  worktreeId: string
  paneKey: string
  dotState?: AgentListRow['dotState']
  timeAt?: number
  botId?: string
  parentPaneKey?: string | null
  childOf?: string | null
}): AgentListRow {
  const hostId = params.hostId ?? 'host1'
  return {
    key: params.key,
    hostId,
    title: `Worker ${params.key}`,
    forked: false,
    dotState: params.dotState ?? 'working',
    timeAt: params.timeAt ?? 5000,
    stale: false,
    offline: false,
    clearable: false,
    depth: 0,
    workers: [],
    entry: {
      worktreeId: params.worktreeId,
      workspaceName: `WS ${params.worktreeId}`,
      repo: 'repo',
      branch: 'main',
      ...(params.botId
        ? { bot: { id: params.botId, name: params.botId, avatar: null, chatSessionId: null } }
        : {}),
      agent: {
        paneKey: params.paneKey,
        agentType: 'claude',
        state: 'working',
        stateStartedAt: params.timeAt ?? 5000,
        parentPaneKey: params.parentPaneKey ?? null,
        ...(params.childOf !== undefined
          ? {
              activity: {
                listed: true,
                status: params.dotState ?? 'working',
                sortAt: params.timeAt ?? 5000,
                title: `Worker ${params.key}`,
                unread: false,
                clearable: false,
                childOf: params.childOf
              }
            }
          : {})
      } as AgentListRow['entry']['agent']
    }
  }
}

describe('home-bot-worker-index', () => {
  it('matches active child workers via botOwner, lineage, in-home subagents, and parentPaneKey while excluding main Home Chat', () => {
    const botA = makeBotRow({ id: 'A' })
    const botB = makeBotRow({ id: 'B' })
    const homePaneA = chatPaneKey('chat-A')

    const routes = [
      {
        key: hostBotsKey('host1'),
        pairedHostId: 'host1',
        executionHost: LOCAL_EXECUTION_HOST_ID,
        installationId: 'inst-1'
      }
    ] as unknown as HomeBotFolderSource['routes']

    const worktreeInfo: Readonly<Record<string, HostWorktreeInfo>> = {
      host1: {
        hostId: 'host1',
        totalWorktrees: 4,
        activeCount: 3,
        rows: [
          {
            worktreeId: 'folder:home-A',
            id: 'folder:home-A',
            repo: 'home',
            repoId: 'home',
            displayName: 'Home A',
            branch: 'main',
            path: '/home-A',
            botHome: true
          } as unknown as Worktree,
          {
            worktreeId: 'wt-stamped-A',
            id: 'wt-stamped-A',
            repo: 'proj',
            repoId: 'proj',
            displayName: 'Stamped A',
            branch: 'feat',
            path: '/wt-stamped-A',
            botOwner: { installationId: 'inst-1', botId: 'A', how: 'spawn', released: false }
          } as unknown as Worktree,
          {
            worktreeId: 'wt-released-A',
            id: 'wt-released-A',
            repo: 'proj',
            repoId: 'proj',
            displayName: 'Released A',
            branch: 'old',
            path: '/wt-released-A',
            botOwner: { installationId: 'inst-1', botId: 'A', how: 'spawn', released: true }
          } as unknown as Worktree,
          {
            worktreeId: 'wt-archived-A',
            id: 'wt-archived-A',
            repo: 'proj',
            repoId: 'proj',
            displayName: 'Archived A',
            branch: 'arch',
            path: '/wt-archived-A',
            isArchived: true,
            botOwner: { installationId: 'inst-1', botId: 'A', how: 'spawn', released: false }
          } as unknown as Worktree,
          {
            worktreeId: 'wt-lineage-A',
            id: 'wt-lineage-A',
            repo: 'proj',
            repoId: 'proj',
            displayName: 'Lineage A',
            branch: 'lin',
            path: '/wt-lineage-A'
          } as unknown as Worktree
        ],
        workspaceLineage: {
          'worktree:wt-lineage-A': {
            childWorkspaceKey: 'worktree:wt-lineage-A',
            parentWorkspaceKey: 'folder:home-A',
            origin: 'orchestration',
            capture: { source: 'orchestration-context', confidence: 'explicit' },
            createdAt: 1
          }
        },
        agents: [
          makeAgentRow({
            key: 'home-chat-A',
            worktreeId: 'folder:home-A',
            paneKey: homePaneA,
            botId: 'A'
          }).entry
        ]
      }
    }

    const wMainChat = makeAgentRow({
      key: 'main-A',
      worktreeId: 'folder:home-A',
      paneKey: homePaneA,
      botId: 'A',
      dotState: 'working',
      timeAt: 9000
    })
    const wStamped = makeAgentRow({
      key: 'stamped-A',
      worktreeId: 'wt-stamped-A',
      paneKey: 'p-stamped',
      dotState: 'working',
      timeAt: 2000
    })
    const wReleased = makeAgentRow({
      key: 'released-A',
      worktreeId: 'wt-released-A',
      paneKey: 'p-released',
      dotState: 'working',
      timeAt: 2500
    })
    const wArchived = makeAgentRow({
      key: 'archived-A',
      worktreeId: 'wt-archived-A',
      paneKey: 'p-archived',
      dotState: 'working',
      timeAt: 2600
    })
    const wLineage = makeAgentRow({
      key: 'lineage-A',
      worktreeId: 'wt-lineage-A',
      paneKey: 'p-lineage',
      dotState: 'permission',
      timeAt: 1000
    })
    const wSideChat = makeAgentRow({
      key: 'side-A',
      worktreeId: 'folder:home-A',
      paneKey: chatPaneKey('side-chat-1'),
      botId: 'A',
      dotState: 'working',
      timeAt: 3000
    })
    const wParentPane = makeAgentRow({
      key: 'child-pane-A',
      worktreeId: 'other-wt',
      paneKey: 'p-child-pane',
      parentPaneKey: homePaneA,
      dotState: 'working',
      timeAt: 4000
    })
    const wUnrelated = makeAgentRow({
      key: 'unrelated',
      worktreeId: 'standalone-wt',
      paneKey: 'p-solo',
      dotState: 'working',
      timeAt: 9999
    })

    const map = indexActiveWorkersByBotKey({
      botRows: [botA, botB],
      activeAgents: [
        wMainChat,
        wStamped,
        wStamped, // duplicate should be deduped
        wReleased,
        wArchived,
        wLineage,
        wSideChat,
        wParentPane,
        wUnrelated
      ],
      worktreeInfo,
      routes
    })

    // Sorted by status (permission first) then recency desc; main home chat, released, archived, unrelated excluded.
    expect(map.get(botA.key)?.map((item) => item.worker.key)).toEqual([
      'lineage-A',
      'child-pane-A',
      'side-A',
      'stamped-A'
    ])
    expect(map.get(botA.key)?.map((item) => item.displayName)).toEqual([
      'Lineage A',
      'WS other-wt',
      'Worker side-A',
      'Stamped A'
    ])
    expect(map.get(botB.key)).toBeUndefined()
  })

  it('indexes ALL child workers (running + idle/done) from data.agentList while excluding main Home Chats and keeping peer Bots separate', () => {
    const botA = makeBotRow({ id: 'A' })
    const botB = makeBotRow({ id: 'B' })
    const homePaneA = chatPaneKey('chat-A')
    const homePaneB = chatPaneKey('chat-B')

    const routes = [
      {
        key: hostBotsKey('host1'),
        pairedHostId: 'host1',
        executionHost: LOCAL_EXECUTION_HOST_ID,
        installationId: 'inst-1'
      }
    ] as unknown as HomeBotFolderSource['routes']

    const makeListedEntry = (params: {
      worktreeId: string
      paneKey: string
      status: 'working' | 'permission' | 'done' | 'idle' | 'interrupted'
      sortAt: number
      title: string
      botId?: string
      parentPaneKey?: string | null
      childOf?: string | null
      listed?: boolean
      agentType?: string
    }) => ({
      worktreeId: params.worktreeId,
      workspaceName: `WS ${params.worktreeId}`,
      repo: 'repo',
      branch: 'main',
      ...(params.botId
        ? { bot: { id: params.botId, name: params.botId, avatar: null, chatSessionId: null } }
        : {}),
      agent: {
        paneKey: params.paneKey,
        agentType: params.agentType ?? 'claude',
        state: params.status === 'working' ? 'working' : 'idle',
        stateStartedAt: params.sortAt,
        parentPaneKey: params.parentPaneKey ?? null,
        activity:
          params.listed === false
            ? { listed: false as const }
            : {
                listed: true as const,
                status: params.status,
                sortAt: params.sortAt,
                title: params.title,
                unread: false,
                clearable: false,
                ...(params.childOf !== undefined ? { childOf: params.childOf } : {})
              }
      } as AgentListRow['entry']['agent']
    })

    const worktreeInfo: Readonly<Record<string, HostWorktreeInfo>> = {
      host1: {
        hostId: 'host1',
        totalWorktrees: 6,
        activeCount: 2,
        rows: [
          {
            worktreeId: 'folder:home-A',
            id: 'folder:home-A',
            repo: 'home',
            repoId: 'home',
            displayName: 'Home A',
            branch: 'main',
            path: '/home-A',
            botHome: true
          } as unknown as Worktree,
          {
            // Peer Bot B home worktree even if stamped/linked under Bot A must NEVER merge into Bot A
            worktreeId: 'folder:home-B',
            id: 'folder:home-B',
            repo: 'home',
            repoId: 'home',
            displayName: 'Home B',
            branch: 'main',
            path: '/home-B',
            botHome: true,
            botOwner: { installationId: 'inst-1', botId: 'A', how: 'spawn', released: false }
          } as unknown as Worktree,
          {
            worktreeId: 'wt-running-A',
            id: 'wt-running-A',
            repo: 'proj',
            repoId: 'proj',
            displayName: 'Running A',
            branch: 'feat-1',
            path: '/wt-running-A',
            botOwner: { installationId: 'inst-1', botId: 'A', how: 'spawn', released: false }
          } as unknown as Worktree,
          {
            worktreeId: 'wt-done-A',
            id: 'wt-done-A',
            repo: 'proj',
            repoId: 'proj',
            displayName: 'Done A',
            branch: 'feat-2',
            path: '/wt-done-A',
            botOwner: { installationId: 'inst-1', botId: 'A', how: 'spawn', released: false }
          } as unknown as Worktree,
          {
            worktreeId: 'wt-lineage-idle-A',
            id: 'wt-lineage-idle-A',
            repo: 'proj',
            repoId: 'proj',
            displayName: 'Lineage Idle A',
            branch: 'feat-3',
            path: '/wt-lineage-idle-A'
          } as unknown as Worktree,
          {
            worktreeId: 'wt-worker-B',
            id: 'wt-worker-B',
            repo: 'proj',
            repoId: 'proj',
            displayName: 'Worker B',
            branch: 'feat-b',
            path: '/wt-worker-B',
            botOwner: { installationId: 'inst-1', botId: 'B', how: 'spawn', released: false }
          } as unknown as Worktree
        ],
        workspaceLineage: {
          'worktree:wt-lineage-idle-A': {
            childWorkspaceKey: 'worktree:wt-lineage-idle-A',
            parentWorkspaceKey: 'folder:home-A',
            origin: 'orchestration',
            capture: { source: 'orchestration-context', confidence: 'explicit' },
            createdAt: 1
          },
          'folder:home-B': {
            childWorkspaceKey: 'folder:home-B',
            parentWorkspaceKey: 'folder:home-A',
            origin: 'orchestration',
            capture: { source: 'orchestration-context', confidence: 'explicit' },
            createdAt: 2
          }
        },
        agents: [
          // Bot A main Home Chat (must be excluded)
          makeListedEntry({
            worktreeId: 'folder:home-A',
            paneKey: homePaneA,
            status: 'working',
            sortAt: 9000,
            title: 'Home A',
            botId: 'A'
          }),
          // Peer Bot B main Home Chat with childOf pointing to Bot A (must NEVER merge into Bot A or Bot B)
          makeListedEntry({
            worktreeId: 'folder:home-B',
            paneKey: homePaneB,
            status: 'idle',
            sortAt: 8500,
            title: 'Home B',
            botId: 'B',
            childOf: homePaneA
          }),
          // Peer Bot B side chat spawned under Bot A pane (must NEVER merge into Bot A)
          makeListedEntry({
            worktreeId: 'folder:home-B',
            paneKey: chatPaneKey('side-B'),
            status: 'done',
            sortAt: 8200,
            title: 'Peer Side B',
            botId: 'B',
            childOf: homePaneA
          }),
          // Bot A running worker (stamped)
          makeListedEntry({
            worktreeId: 'wt-running-A',
            paneKey: 'p-run-A',
            status: 'working',
            sortAt: 5000,
            title: 'Running Worker A',
            agentType: 'codex'
          }),
          // Bot A finished/done worker (stamped)
          makeListedEntry({
            worktreeId: 'wt-done-A',
            paneKey: 'p-done-A',
            status: 'done',
            sortAt: 4000,
            title: 'Done Worker A',
            agentType: 'antigravity'
          }),
          // Bot A idle worker (lineage)
          makeListedEntry({
            worktreeId: 'wt-lineage-idle-A',
            paneKey: 'p-idle-A',
            status: 'idle',
            sortAt: 3000,
            title: 'Idle Lineage A',
            agentType: 'claude'
          }),
          // Bot A child worker linked via activity.childOf (nested under Home A)
          makeListedEntry({
            worktreeId: 'other-wt',
            paneKey: 'p-child-A',
            status: 'done',
            sortAt: 4500,
            title: 'Child Done A',
            childOf: homePaneA
          }),
          // Bot A unlisted worker (must be excluded by hostAgents)
          makeListedEntry({
            worktreeId: 'wt-done-A',
            paneKey: 'p-unlisted-A',
            status: 'done',
            sortAt: 4600,
            title: 'Unlisted A',
            listed: false
          }),
          // Bot B own idle worker (belongs strictly to Bot B, not Bot A)
          makeListedEntry({
            worktreeId: 'wt-worker-B',
            paneKey: 'p-worker-B',
            status: 'idle',
            sortAt: 2000,
            title: 'Worker B',
            agentType: 'claude'
          })
        ]
      }
    }

    const agentList: AgentListInput = {
      hosts: [{ id: 'host1' }],
      hostStates: { host1: 'connected' },
      worktreeInfo,
      now: 10_000
    }

    const map = indexAllWorkersByBotKey({
      botRows: [botA, botB],
      agentList,
      routes
    })

    // Bot A gets running + done + idle workers sorted by status then recency; main chats, unlisted, and peer Bot B excluded.
    expect(map.get(botA.key)?.map((item) => item.worker.entry.agent.paneKey)).toEqual([
      'p-run-A',
      'p-child-A',
      'p-done-A',
      'p-idle-A'
    ])
    expect(map.get(botA.key)?.map((item) => item.displayName)).toEqual([
      'Running A',
      'WS other-wt',
      'Done A',
      'Lineage Idle A'
    ])
    // Bot B keeps only its own worker independently.
    expect(map.get(botB.key)?.map((item) => item.worker.entry.agent.paneKey)).toEqual([
      'p-worker-B'
    ])
    expect(map.get(botB.key)?.map((item) => item.displayName)).toEqual(['Worker B'])
  })

  it('deduplicates child worker workspaces by (hostId, execHost, worktreeId) and picks the most active/recent session', () => {
    const botA = makeBotRow({ id: 'A' })
    const routes = [
      {
        key: hostBotsKey('host1'),
        pairedHostId: 'host1',
        executionHost: LOCAL_EXECUTION_HOST_ID,
        installationId: 'inst-1'
      }
    ] as unknown as HomeBotFolderSource['routes']
    const wt = (displayName: string, hostId?: string) =>
      ({
        worktreeId: 'wt-finance',
        id: 'wt-finance',
        repo: 'intel',
        repoId: 'intel',
        displayName,
        branch: 'main',
        path: '/wt-finance',
        ...(hostId ? { hostId } : {}),
        botOwner: { installationId: 'inst-1', botId: 'A', how: 'spawn', released: false }
      }) as unknown as Worktree
    const mk = (
      key: string,
      paneKey: string,
      dotState: AgentListRow['dotState'],
      timeAt: number,
      title: string,
      execHost?: string
    ): AgentListRow => ({
      key,
      hostId: 'host1',
      title,
      forked: false,
      dotState,
      timeAt,
      stale: false,
      offline: false,
      clearable: false,
      depth: 0,
      workers: [],
      entry: {
        worktreeId: 'wt-finance',
        workspaceName: 'fallback-ws',
        repo: 'intel',
        branch: 'main',
        ...(execHost ? { executionHost: { id: execHost as 'local', label: execHost } } : {}),
        agent: {
          paneKey,
          agentType: 'claude',
          state: dotState === 'working' ? 'working' : 'idle',
          stateStartedAt: timeAt,
          parentPaneKey: null
        } as AgentListRow['entry']['agent']
      }
    })
    const map = indexActiveWorkersByBotKey({
      botRows: [botA],
      activeAgents: [
        mk('s-idle', 'p-idle', 'idle', 1000, 'Initialize repo'),
        mk('s-working-old', 'p-work-old', 'working', 2000, 'Took over task A'),
        mk('s-working-new', 'p-work-new', 'working', 4000, 'Took over task B'),
        mk('s-wsl', 'p-wsl', 'done', 9000, 'Ephemeral WSL task', 'runtime:wsl:ubuntu')
      ],
      worktreeInfo: {
        host1: {
          hostId: 'host1',
          totalWorktrees: 2,
          activeCount: 2,
          rows: [wt('Worker-Earnings'), wt('Worker-Earnings (WSL)', 'runtime:wsl:ubuntu')]
        }
      },
      routes
    })
    const items = map.get(botA.key) ?? []
    expect(items.map((item) => ({ key: item.worker.key, name: item.displayName }))).toEqual([
      { key: 's-working-new', name: 'Worker-Earnings' },
      { key: 's-wsl', name: 'Worker-Earnings (WSL)' }
    ])
  })

  it('resolves stable worker display names with strict fallback order and keeps Bot Home side-chats separate', () => {
    const botA = makeBotRow({ id: 'A' })
    const homePaneA = chatPaneKey('chat-A')
    const routes = [
      {
        key: hostBotsKey('host1'),
        pairedHostId: 'host1',
        executionHost: LOCAL_EXECUTION_HOST_ID,
        installationId: 'inst-1'
      }
    ] as unknown as HomeBotFolderSource['routes']
    const wt = (worktreeId: string, displayName: string, extra: Record<string, unknown> = {}) =>
      ({
        worktreeId,
        id: worktreeId,
        repo: 'proj',
        repoId: 'proj',
        displayName,
        branch: 'main',
        path: `/${worktreeId}`,
        ...extra
      }) as unknown as Worktree
    const ag = (
      worktreeId: string,
      paneKey: string,
      status: 'working' | 'done' | 'idle',
      sortAt: number,
      title: string,
      workspaceName: string,
      botId?: string
    ) => ({
      worktreeId,
      workspaceName,
      repo: 'proj',
      branch: 'main',
      ...(botId ? { bot: { id: botId, name: botId, avatar: null, chatSessionId: null } } : {}),
      agent: {
        paneKey,
        agentType: 'claude',
        state: status === 'working' ? 'working' : 'idle',
        stateStartedAt: sortAt,
        parentPaneKey: null,
        activity: { listed: true as const, status, sortAt, title, unread: false, clearable: false }
      } as AgentListRow['entry']['agent']
    })
    const owner = {
      botOwner: { installationId: 'inst-1', botId: 'A', how: 'spawn', released: false }
    }
    const items =
      indexAllWorkersByBotKey({
        botRows: [botA],
        agentList: {
          hosts: [{ id: 'host1' }],
          hostStates: { host1: 'connected' },
          now: 10_000,
          worktreeInfo: {
            host1: {
              hostId: 'host1',
              totalWorktrees: 3,
              activeCount: 3,
              rows: [
                wt('folder:home-A', 'Parent Bot A', { botHome: true }),
                wt('wt-named', 'Worker-Media', owner),
                wt('wt-blank-name', '   ', owner)
              ],
              agents: [
                ag('folder:home-A', homePaneA, 'idle', 9000, 'Main Home', 'Parent Bot A', 'A'),
                ag(
                  'wt-named',
                  'p-named',
                  'working',
                  5000,
                  'Took over urgent video render',
                  'raw-workspace-name'
                ),
                ag(
                  'wt-blank-name',
                  'p-blank',
                  'done',
                  4000,
                  'Initialize pipeline',
                  'WS-Fallback-Name'
                ),
                ag(
                  'folder:home-A',
                  chatPaneKey('side-1'),
                  'done',
                  3500,
                  'Side chat 1',
                  'Parent Bot A',
                  'A'
                ),
                ag(
                  'folder:home-A',
                  chatPaneKey('side-2'),
                  'idle',
                  3000,
                  'Side chat 2',
                  'Parent Bot A',
                  'A'
                )
              ]
            }
          }
        },
        routes
      }).get(botA.key) ?? []
    expect(
      items.map((item) => ({ pane: item.worker.entry.agent.paneKey, name: item.displayName }))
    ).toEqual([
      { pane: 'p-named', name: 'Worker-Media' },
      { pane: 'p-blank', name: 'WS-Fallback-Name' },
      { pane: chatPaneKey('side-1'), name: 'Side chat 1' },
      { pane: chatPaneKey('side-2'), name: 'Side chat 2' }
    ])
  })

  it('indexes WSL workers listed in info.wslWorkspaces via botOwner with container executionHost', () => {
    const botA = makeBotRow({ id: 'A' })
    const routes: HomeBotFolderSource['routes'] = [
      {
        key: hostBotsKey('host1'),
        pairedHostId: 'host1',
        executionHost: LOCAL_EXECUTION_HOST_ID,
        installationId: 'inst-1',
        mode: 'live',
        answer: { kind: 'bots', enabled: true, bots: [], takesCreate: true }
      } as unknown as HomeBotFolderSource['routes'][number]
    ]
    const wslHostId = 'runtime:wsl-ubuntu' as const
    const wslWorktree = {
      worktreeId: 'wt-wsl-1',
      repo: 'app',
      repoId: 'r1',
      displayName: 'WSL Worker',
      branch: 'feat/wsl',
      path: '/home/dev/app',
      botOwner: { installationId: 'inst-1', botId: 'A', how: 'spawn', released: false }
    } as unknown as Worktree
    const wslAgent: AgentListRow = {
      ...makeAgentRow({ key: 'wsl-worker-1', worktreeId: 'wt-wsl-1', paneKey: 'pane-wsl-1' }),
      entry: {
        worktreeId: 'wt-wsl-1',
        workspaceName: 'raw-wsl',
        repo: 'app',
        branch: 'feat/wsl',
        executionHost: { id: wslHostId, label: 'Ubuntu' },
        agent: {
          paneKey: 'pane-wsl-1',
          agentType: 'claude',
          state: 'working',
          stateStartedAt: 5000,
          parentPaneKey: null,
          activity: {
            listed: true,
            status: 'working',
            sortAt: 5000,
            title: 'Running in WSL',
            unread: false,
            clearable: false
          }
        } as AgentListRow['entry']['agent']
      }
    }

    const mapped = indexActiveWorkersByBotKey({
      botRows: [botA],
      activeAgents: [wslAgent],
      worktreeInfo: {
        host1: {
          hostId: 'host1',
          totalWorktrees: 1,
          activeCount: 1,
          rows: [],
          wslWorkspaces: [{ hostId: wslHostId, rows: [wslWorktree] }]
        }
      },
      routes
    })

    const items = mapped.get(botA.key) ?? []
    expect(items).toHaveLength(1)
    expect(items[0]?.displayName).toBe('WSL Worker')
    expect(items[0]?.worker.key).toBe('wsl-worker-1')
  })
})
