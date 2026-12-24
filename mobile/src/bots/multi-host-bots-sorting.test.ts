import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { describe, expect, it } from 'vitest'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { homeBotRows, type HomeBotRowsInput } from '../home/bots/home-bot-rows'
import type { HomeComputerBots } from '../home/bots/home-bots-query'
import type { Translate } from '../i18n/mobile-i18n'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { toForeignPairedBotHostId } from './foreign-paired-bot-host-id'
import { drawBotRow } from './host-bot-row-draw'
import { buildHostBotSections, type HostBotListing } from './host-bot-sections'
import { mergeMultiHostBotListings } from './host-bot-multi-host'
import { hostBotsKey } from './host-bots-read'
import { phoneBotSchema, type PhoneBot } from './host-bots-operations'

const t: Translate = (_key, fallback) => fallback

function agentRow(
  paneKey: string,
  agentType: RuntimeWorktreeAgentRow['agentType'],
  stateStartedAt: number,
  state: RuntimeWorktreeAgentRow['state'] = 'done'
): RuntimeWorktreeAgentRow {
  return {
    paneKey,
    parentPaneKey: null,
    agentType,
    state,
    stateStartedAt,
    updatedAt: stateStartedAt,
    prompt: '',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false
  }
}

const makeBot = (id: string, name: string, createdAt = 100): PhoneBot =>
  phoneBotSchema.parse({
    id,
    name,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    avatar: null,
    agent: 'claude',
    paused: false,
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: null,
    google: false,
    createdAt
  })

const makeHomeRow = (
  id: string,
  name: string,
  hostId: ExecutionHostId,
  lastActivityAt: number
): Worktree => ({
  worktreeId: folderWorkspaceKey(`fw-${id}`),
  repoId: `folder:fw-${id}`,
  repo: name,
  displayName: name,
  branch: '',
  path: '',
  linkedPR: null,
  isPinned: false,
  liveTerminalCount: 0,
  hasAttachedPty: false,
  hostId,
  workspaceKind: 'folder-workspace',
  botHome: true,
  lastActivityAt,
  unread: false
})

const makeComputerBots = (
  pairedHostId: string,
  bots: PhoneBot[],
  needsYou: Record<string, number> = {},
  installationId?: string
): HomeComputerBots => ({
  answers: [
    {
      key: hostBotsKey(pairedHostId),
      pairedHostId,
      executionHost: LOCAL_EXECUTION_HOST_ID,
      ...(installationId ? { installationId } : {}),
      answer: {
        kind: 'bots',
        enabled: true,
        hideBotCreated: false,
        view: DEFAULT_BOT_SIDEBAR_VIEW,
        takesCreate: true,
        takesTemplates: false,
        bots,
        waits: {},
        needsYou
      }
    }
  ],
  groupsByKey: {},
  accessRequests: {},
  epoch: 'e1',
  readAt: 1000
})

describe('Mobile Home multi-machine bots sorting & deduplication', () => {
  it('sorts mac-studio and orca-ha bots globally by Needs you then activityAt regardless of host order', () => {
    const macOld = makeBot('mac-old', 'Mac Old', 100)
    const macNew = makeBot('mac-new', 'Mac New', 100)
    const haNeeds = makeBot('ha-needs', 'HA Needs You', 100)
    const haRecent = makeBot('ha-recent', 'HA Recent', 100)

    const baseInput = (hosts: { id: string; name: string }[]): HomeBotRowsInput => ({
      hosts,
      hostStates: { 'mac-studio': 'connected', 'orca-ha': 'connected' },
      unreachableHosts: new Set(),
      botsByHost: {
        'mac-studio': makeComputerBots('mac-studio', [macOld, macNew], {}, 'inst-mac'),
        'orca-ha': makeComputerBots('orca-ha', [haNeeds, haRecent], { 'ha-needs': 1 }, 'inst-ha')
      },
      ownWorkByHost: {
        'mac-studio': {
          chats: {},
          lastChatActivityAt: { 'mac-old': 200, 'mac-new': 900 },
          epoch: 'e1'
        },
        'orca-ha': {
          chats: {},
          lastChatActivityAt: { 'ha-needs': 150, 'ha-recent': 600 },
          epoch: 'e1'
        }
      },
      freshHosts: new Set(['mac-studio', 'orca-ha']),
      kept: {},
      hydrated: new Set(['mac-studio', 'orca-ha']),
      worktreeInfo: {},
      now: 1000,
      t
    })

    const macFirst = homeBotRows(
      baseInput([
        { id: 'mac-studio', name: "Chris's Mac Studio" },
        { id: 'orca-ha', name: 'orca-ha' }
      ])
    )
    const haFirst = homeBotRows(
      baseInput([
        { id: 'orca-ha', name: 'orca-ha' },
        { id: 'mac-studio', name: "Chris's Mac Studio" }
      ])
    )

    const expected = ['HA Needs You', 'Mac New', 'HA Recent', 'Mac Old']
    expect(macFirst.rows.map((row) => row.title)).toEqual(expected)
    expect(haFirst.rows.map((row) => row.title)).toEqual(expected)
  })

  it('deduplicates bots appearing on both direct and relayed routes even when installationId is absent', () => {
    const sharedBot = makeBot('ha-1', 'Home Assistant', 500)
    const macWithRelayedHa: HomeComputerBots = {
      answers: [
        {
          key: hostBotsKey('mac-studio'),
          pairedHostId: 'mac-studio',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          answer: {
            kind: 'bots',
            enabled: true,
            hideBotCreated: false,
            view: DEFAULT_BOT_SIDEBAR_VIEW,
            takesCreate: true,
            takesTemplates: false,
            bots: [makeBot('mac-1', 'Central Command', 300)],
            waits: {},
            needsYou: {}
          }
        },
        {
          key: hostBotsKey('mac-studio', toRuntimeExecutionHostId('orca-ha')),
          pairedHostId: 'mac-studio',
          executionHost: toRuntimeExecutionHostId('orca-ha'),
          serverLabel: 'orca-ha',
          answer: {
            kind: 'bots',
            enabled: true,
            hideBotCreated: false,
            view: DEFAULT_BOT_SIDEBAR_VIEW,
            takesCreate: true,
            takesTemplates: false,
            bots: [sharedBot],
            waits: {},
            needsYou: {}
          }
        }
      ],
      groupsByKey: {},
      accessRequests: {},
      epoch: 'e1',
      readAt: 1000
    }

    const result = homeBotRows({
      hosts: [
        { id: 'mac-studio', name: "Chris's Mac Studio" },
        { id: 'orca-ha', name: 'orca-ha' }
      ],
      hostStates: { 'mac-studio': 'connected', 'orca-ha': 'connected' },
      unreachableHosts: new Set(),
      botsByHost: {
        'mac-studio': macWithRelayedHa,
        'orca-ha': makeComputerBots('orca-ha', [sharedBot])
      },
      freshHosts: new Set(['mac-studio', 'orca-ha']),
      kept: {},
      hydrated: new Set(['mac-studio', 'orca-ha']),
      worktreeInfo: {},
      now: 1000,
      t
    })

    expect(result.rows.map((row) => row.title)).toEqual(['Home Assistant', 'Central Command'])
    // Direct pairing wins over relayed route.
    expect(result.rows[0]?.pairedHostId).toBe('orca-ha')
    expect(result.rows[0]?.executionHost).toBe(LOCAL_EXECUTION_HOST_ID)
  })

  it('surfaces N working counts and working sort priority for relayed orca-ha bots on Home', () => {
    const haHostId = toRuntimeExecutionHostId('orca-ha')
    const haCoord = makeBot('ha-coord', 'Orca Coordinator', 100)
    const macIdle = makeBot('mac-idle', 'Mac Idle Bot', 900)

    const haHomeRow = makeHomeRow('ha-coord', 'Orca Coordinator', haHostId, 100)
    const haWorker1: Worktree = {
      ...makeHomeRow('w1', 'Worker 1', haHostId, 200),
      worktreeId: 'wt-1',
      workspaceKind: 'git',
      botHome: undefined,
      sidebarStatus: 'working',
      botOwner: { botId: 'ha-coord', installationId: 'inst-ha', how: 'created' }
    }
    const haWorker2: Worktree = {
      ...makeHomeRow('w2', 'Worker 2', haHostId, 200),
      worktreeId: 'wt-2',
      workspaceKind: 'git',
      botHome: undefined,
      sidebarStatus: 'working',
      botOwner: { botId: 'ha-coord', installationId: 'inst-ha', how: 'created' }
    }

    const result = homeBotRows({
      hosts: [{ id: 'mac-studio', name: "Chris's Mac Studio" }],
      hostStates: { 'mac-studio': 'connected' },
      unreachableHosts: new Set(),
      botsByHost: {
        'mac-studio': {
          answers: [
            {
              key: hostBotsKey('mac-studio'),
              pairedHostId: 'mac-studio',
              executionHost: LOCAL_EXECUTION_HOST_ID,
              installationId: 'inst-mac',
              answer: {
                kind: 'bots',
                enabled: true,
                hideBotCreated: false,
                view: DEFAULT_BOT_SIDEBAR_VIEW,
                takesCreate: true,
                takesTemplates: false,
                bots: [macIdle],
                waits: {},
                needsYou: {}
              }
            },
            {
              key: hostBotsKey('mac-studio', haHostId),
              pairedHostId: 'mac-studio',
              executionHost: haHostId,
              installationId: 'inst-ha',
              serverLabel: 'orca-ha',
              answer: {
                kind: 'bots',
                enabled: true,
                hideBotCreated: false,
                view: DEFAULT_BOT_SIDEBAR_VIEW,
                takesCreate: true,
                takesTemplates: false,
                bots: [haCoord],
                waits: {},
                needsYou: {}
              }
            }
          ],
          groupsByKey: {},
          accessRequests: {},
          epoch: 'e1',
          readAt: 1000
        }
      },
      freshHosts: new Set(['mac-studio']),
      kept: {},
      hydrated: new Set(['mac-studio']),
      worktreeInfo: {
        'mac-studio': {
          hostId: 'mac-studio',
          totalWorktrees: 3,
          activeCount: 2,
          rows: [makeHomeRow('mac-idle', 'Mac Idle Bot', LOCAL_EXECUTION_HOST_ID, 900)],
          wslWorkspaces: [{ hostId: haHostId, rows: [haHomeRow, haWorker1, haWorker2] }]
        }
      },
      now: 1000,
      t: (_key, fallback, params) =>
        fallback.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(params?.[key] ?? ''))
    })

    // Relayed orca-ha bot with 2 working workers sorts above idle Mac bot with newer createdAt/activityAt
    expect(result.rows.map((row) => row.title)).toEqual(['Orca Coordinator', 'Mac Idle Bot'])
    expect(result.rows[0]?.preview).toContain('2 working')
  })

  it('prevents stale unread flags and daemon-restart folder timestamps from scrambling chronological or working order', () => {
    const haHostId = toRuntimeExecutionHostId('orca-ha')
    const now = 1_797_653_500_000
    const hour = 3_600_000
    const min = 60_000

    // DAW Coordinator on orca-ha: daemon-restart wtLastAct = 11m ago, but real chat agent = 7d ago!
    const dawBot = makeBot('daw', 'DAW Coordinator', 100)
    // Central Command on mac-studio: real chat agent = 34m ago, wtLastAct = 3h ago!
    const centralBot = makeBot('central', 'Central Command', 100)
    // Local Hermes on mac-studio: working right now (3m ago), read (unread=false)
    const workingBot = makeBot('working', 'Local Hermes', 100)
    // Hermes on orca-ha: idle, stale unread=true, real chat = 7h ago, wtLastAct = 10m ago!
    const staleUnreadBot = makeBot('stale-unread', 'Hermes', 100)

    const macListing: HostBotListing = {
      kind: 'listed',
      hostId: LOCAL_EXECUTION_HOST_ID,
      hostLabel: "Chris's Mac Studio",
      bots: [centralBot, workingBot],
      hideBotCreated: false,
      view: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' },
      workspaceLineage: {},
      worktreeLineage: {},
      needsYou: {}
    }
    const haListing: HostBotListing = {
      kind: 'listed',
      hostId: haHostId,
      hostLabel: 'orca-ha',
      bots: [dawBot, staleUnreadBot],
      hideBotCreated: false,
      view: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' },
      workspaceLineage: {},
      worktreeLineage: {},
      needsYou: {}
    }

    const rows: Worktree[] = [
      {
        ...makeHomeRow('central', 'Central Command', LOCAL_EXECUTION_HOST_ID, now - 3 * hour),
        agents: [agentRow('p-c', 'claude', now - 34 * min)]
      },
      {
        ...makeHomeRow('working', 'Local Hermes', LOCAL_EXECUTION_HOST_ID, now - 3 * min),
        sidebarStatus: 'working',
        unread: false,
        agents: [agentRow('p-w', 'hermes', now - 3 * min, 'working')]
      },
      {
        ...makeHomeRow('daw', 'DAW Coordinator', haHostId, now - 11 * min),
        agents: [agentRow('p-d', 'claude', now - 7 * 24 * hour)]
      },
      {
        ...makeHomeRow('stale-unread', 'Hermes', haHostId, now - 10 * min),
        unread: true,
        agents: [agentRow('p-s', 'hermes', now - 7 * hour)]
      }
    ]

    const sections = buildHostBotSections({
      pairedHostId: 'host-mac',
      rows,
      listings: [haListing, macListing],
      collapsedGroups: new Set(),
      repoHostIdByRepoId: new Map(),
      search: '',
      showPaused: false,
      drawRow: drawBotRow(null),
      chatTrees: new Map(),
      chatFolds: {},
      chatSteps: {},
      t
    })

    // Working first, then strictly monotonic by real chat time (34m -> 7h -> 7d), NOT daemon-restart 10m/11m!
    expect(sections.sections[0]?.data.map((item) => item.row.displayName)).toEqual([
      'Local Hermes',
      'Central Command',
      'Hermes',
      'DAW Coordinator'
    ])
  })
})

describe('Mobile Host Screen multi-machine bots aggregation & sorting', () => {
  it('merges other directly paired hosts, synthesizes missing folder homes, and sorts globally regardless of host arrival order', () => {
    const macBot = makeBot('mac-1', 'Mac Studio Bot', 200)
    const haNeedsBot = makeBot('ha-needs', 'HA Urgent Bot', 100)
    const haNewerBot = makeBot('ha-new', 'HA Newer Bot', 800)

    const macListing: HostBotListing = {
      kind: 'listed',
      hostId: LOCAL_EXECUTION_HOST_ID,
      hostLabel: "Chris's Mac Studio",
      installationId: 'inst-mac',
      bots: [macBot],
      hideBotCreated: false,
      view: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' },
      workspaceLineage: {},
      worktreeLineage: {},
      needsYou: {}
    }

    const foreignHaListing: Extract<HostBotListing, { kind: 'listed' }> = {
      kind: 'listed',
      hostId: toForeignPairedBotHostId('orca-ha'),
      hostLabel: 'orca-ha',
      installationId: 'inst-ha',
      bots: [haNeedsBot, haNewerBot],
      hideBotCreated: false,
      view: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' },
      workspaceLineage: {},
      worktreeLineage: {},
      needsYou: { 'ha-needs': 1 }
    }

    const merged = mergeMultiHostBotListings([macListing], [foreignHaListing])
    expect(merged).toHaveLength(2)

    const buildWithOrder = (listings: HostBotListing[]) =>
      buildHostBotSections({
        pairedHostId: 'mac-studio',
        rows: [makeHomeRow('mac-1', 'Mac Studio Bot', LOCAL_EXECUTION_HOST_ID, 400)],
        listings,
        collapsedGroups: new Set(),
        repoHostIdByRepoId: new Map(),
        search: '',
        showPaused: false,
        drawRow: drawBotRow(null),
        chatTrees: new Map(),
        chatFolds: {},
        chatSteps: {},
        t
      })

    const macFirst = buildWithOrder(merged)
    const haFirst = buildWithOrder([foreignHaListing, macListing])

    const expected = ['HA Urgent Bot', 'HA Newer Bot', 'Mac Studio Bot']
    expect(macFirst.sections[0]?.data.map((item) => item.row.displayName)).toEqual(expected)
    expect(haFirst.sections[0]?.data.map((item) => item.row.displayName)).toEqual(expected)
    // Foreign paired host bots carry their host badge.
    expect(macFirst.sections[0]?.data[0]?.view.botFacts?.host?.label).toBe('orca-ha')

    // Even when saved local sortBy is 'manual' with no explicit sidebarOrder, multi-host falls back to smart.
    const manualMacListing: HostBotListing = {
      ...macListing,
      view: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'manual' }
    }
    const manualMulti = buildWithOrder([manualMacListing, foreignHaListing])
    expect(manualMulti.sections[0]?.data.map((item) => item.row.displayName)).toEqual(expected)
  })
})
