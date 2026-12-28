import { describe, expect, it } from 'vitest'
import type { Translate } from '../i18n/mobile-i18n'
import { hostAgents, type AgentListInput } from '../agents/agent-list-rows'
import { buildAgentList, DEFAULT_AGENT_LIST_VIEW } from '../agents/agent-list-model'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/sidebar/bot-sidebar-view'
import { hostBotsKey } from '../bots/core/host-bots-read'
import type { KeptComputerBots } from '../bots/hosts/kept-computer-bots'
import { homeBotPreview } from './bots/home-bot-row-views'
import { homeBotRows, homeNewBotComputers } from './bots/home-bot-rows'
import { homeSideChatBots } from './bots/home-bot-kept-rows'
import {
  classifyHomeHostConnection,
  homeNotConnectedHostIds,
  homeUnreachableHostIds,
  type HomeHostConnectionInputs
} from './home-host-connection-projection'

const t: Translate = (_key, fallback) => fallback

describe('non-auto-connected paired hosts', () => {
  const hosts = [
    { id: 'h1', name: 'Mac One', endpoint: 'https://h1.invalid' },
    { id: 'h2', name: 'Mac Two', endpoint: 'https://h2.invalid' }
  ]

  const inputs: HomeHostConnectionInputs = {
    autoConnectHostIds: ['h1'],
    hostAttempts: {},
    hostConnections: {},
    hostLastConnected: { h1: 1000 },
    hostStates: { h1: 'connected' }
  }

  it('classifies hosts beyond auto-connect limit as Not connected instead of unreachable/offline', () => {
    const h2 = classifyHomeHostConnection(hosts[1]!, inputs, t)
    expect(h2).toEqual({
      state: 'disconnected',
      verdict: { kind: 'normal', label: 'Not connected' }
    })

    expect(homeNotConnectedHostIds(hosts, inputs)).toEqual(['h2'])
    expect(homeUnreachableHostIds(hosts, inputs, 2000, t)).toEqual([])
  })

  it('surfaces steady relay verdicts for non-auto-connect hosts after a failed manual connect attempt', () => {
    const failedManualInputs: HomeHostConnectionInputs = {
      autoConnectHostIds: ['h1'],
      hostAttempts: { h2: 1 },
      hostConnections: {
        h2: {
          hostId: 'h2',
          path: 'relay',
          pendingPath: null,
          pairingRejected: false,
          relayHostReachability: 'host-offline'
        }
      },
      hostLastConnected: { h1: 1000, h2: null },
      hostStates: { h1: 'connected', h2: 'disconnected' }
    }

    const h2 = classifyHomeHostConnection(hosts[1]!, failedManualInputs, t, 2000)
    expect(h2.state).toBe('disconnected')
    expect(h2.verdict.label).not.toBe('Not connected')
    expect(homeNotConnectedHostIds(hosts, failedManualInputs)).toEqual([])
    expect(homeUnreachableHostIds(hosts, failedManualInputs, 2000, t)).toEqual(['h2'])
  })

  it('labels kept bots on un-auto-connected hosts as Not connected rather than Offline', () => {
    const keptH2: KeptComputerBots = {
      answers: [
        {
          key: hostBotsKey('h2'),
          pairedHostId: 'h2',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          readAt: 500,
          answer: {
            kind: 'bots',
            bots: [
              {
                id: 'bot-1',
                name: 'Triage Bot',
                folder: 'triage-bot',
                folderWorkspaceId: 'ws-triage',
                avatar: null,
                paused: false,
                agent: 'claude',
                notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
                members: [],
                slack: null,
                linear: null,
                github: null,
                chatSessionId: 'chat-1',
                chatStartedAt: 400
              }
            ],
            hideBotCreated: false,
            view: DEFAULT_BOT_SIDEBAR_VIEW,
            enabled: true,
            takesCreate: true,
            takesTemplates: false,
            waits: {},
            needsYou: {}
          }
        }
      ],
      groupsByKey: {
        [hostBotsKey('h2')]: [
          {
            id: 'group-1',
            name: 'Ops Room',
            hostId: 'local',
            revision: 1,
            folder: 'ops-room',
            folderWorkspaceId: 'fw-ops',
            createdAt: 100,
            members: [],
            replyMode: { kind: 'all' },
            latest: { authorName: 'Triage Bot', text: 'Cached message', at: 450 }
          }
        ]
      },
      lastActivity: { [`${hostBotsKey('h2')}\nbot:bot-1`]: 400 }
    }

    const result = homeBotRows({
      hosts,
      hostStates: { h1: 'connected' },
      unreachableHosts: new Set(homeUnreachableHostIds(hosts, inputs, 2000, t)),
      notConnectedHosts: new Set(homeNotConnectedHostIds(hosts, inputs)),
      botsByHost: {},
      freshHosts: new Set(),
      kept: { h2: keptH2 },
      hydrated: new Set(['h1', 'h2']),
      worktreeInfo: {},
      now: 60_000,
      t
    })

    const botRow = result.rows.find((row) => row.pairedHostId === 'h2' && row.kind === 'bot')
    expect(botRow?.offline).toBeUndefined()
    expect(botRow?.notConnected).toBe(true)
    expect(botRow?.preview).toBe('Not connected')

    const groupRow = result.rows.find((row) => row.pairedHostId === 'h2' && row.kind === 'group')
    expect(groupRow?.offline).toBeUndefined()
    expect(groupRow?.notConnected).toBe(true)
    expect(groupRow?.preview).toBe('Not connected')
    expect(groupRow && homeBotPreview(groupRow, t)).toBe('Not connected')

    expect(homeSideChatBots(result.rows)).toEqual([])
    expect(result.unavailable.filter((entry) => entry.key.startsWith('h2'))).toEqual([])

    const newBotComputers = homeNewBotComputers(result, t)
    expect(newBotComputers.find((c) => c.id === hostBotsKey('h2'))?.refusal).toBe('Not connected')
  })

  it('marks un-auto-connected agent hosts and rows as notConnected across groupings', () => {
    const agentInput: AgentListInput = {
      hosts,
      hostStates: { h1: 'connected' },
      notConnectedHosts: new Set(['h2']),
      worktreeInfo: {
        h2: {
          hostId: 'h2',
          totalWorktrees: 1,
          activeCount: 0,
          rows: [],
          agents: [
            {
              worktreeId: 'repo-1::/tmp/wt-1',
              workspaceName: 'wt-1',
              repo: 'repo-1',
              branch: 'main',
              agent: {
                paneKey: 'pane-1',
                parentPaneKey: null,
                state: 'idle',
                agentType: 'claude',
                prompt: 'Check open pull requests',
                taskTitle: null,
                displayName: 'Agent 1',
                lastAssistantMessage: null,
                toolName: null,
                toolInput: null,
                interrupted: false,
                stateStartedAt: 400,
                updatedAt: 500
              }
            }
          ],
          countsProvenAt: 500
        }
      },
      now: 60_000
    }
    const h2Agents = hostAgents(agentInput, 'h2')
    expect(h2Agents.offline).toBe(false)
    expect(h2Agents.notConnected).toBe(true)
    expect(h2Agents.roots[0]?.offline).toBe(false)
    expect(h2Agents.roots[0]?.notConnected).toBe(true)

    const list = buildAgentList(agentInput, {
      view: { ...DEFAULT_AGENT_LIST_VIEW, groupBy: 'desktop' },
      hostFilter: null,
      query: ''
    })
    const h2Section = list.sections.find((section) => section.hostId === 'h2')
    expect(h2Section?.lastSeen).toEqual({ offline: false, notConnected: true, at: 500 })

    for (const groupBy of ['workspace', 'project', 'agent'] as const) {
      const grouped = buildAgentList(agentInput, {
        view: { ...DEFAULT_AGENT_LIST_VIEW, groupBy },
        hostFilter: null,
        query: ''
      })
      const h2Row = grouped.sections.flatMap((section) => section.rows).find((row) => row.hostId === 'h2')
      expect(h2Row?.notConnected).toBe(true)
      expect(h2Row?.offline).toBe(false)
    }

    const searched = buildAgentList(agentInput, {
      view: DEFAULT_AGENT_LIST_VIEW,
      hostFilter: null,
      query: 'wt-1'
    })
    expect(searched.sections[0]?.rows[0]?.notConnected).toBe(true)
  })
})
