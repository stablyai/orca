import { describe, expect, it } from 'vitest'
import type { ConnectorAccessRequest } from '../../../src/shared/connector-bot-access-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { AgentListInput } from '../agents/agent-list-rows'
import type { PhoneBot } from '../bots/core/host-bots-operations'
import {
  activityBotMatchesFilters,
  activitySelectedBotIdentities,
  buildActivityList,
  type ActivityBotRow
} from './activity-entries'

const NOW = Date.UTC(2026, 11, 29, 12, 0, 0)

function makePhoneBot(id: string): PhoneBot {
  return {
    id,
    name: `Bot ${id}`,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    avatar: null,
    avatarColor: undefined,
    avatarOutfit: undefined,
    paused: false,
    agent: 'claude',
    permissionMode: undefined,
    launch: undefined,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    slackApps: undefined,
    linear: null,
    linearWorkspaces: undefined,
    github: null,
    google: undefined,
    lookAround: undefined,
    tidyUp: undefined,
    skillProjects: undefined,
    itemsStale: undefined,
    cancelledWaits: undefined,
    chatSessionId: null,
    chatStartedAt: undefined,
    offerAnswers: undefined,
    acceptedOffers: undefined,
    shareViewer: undefined,
    sharedFrom: undefined,
    createdAt: 1,
    updatedAt: 1
  }
}

function accessRequest(botId: string, suffix: string): ConnectorAccessRequest {
  return {
    requestId: `${botId}-${suffix}`,
    botId,
    source: 'slack',
    workspaceId: 'ws-1',
    workspaceName: 'Workspace',
    requester: {
      id: `requester-${suffix}`,
      name: 'Requester',
      handle: 'requester',
      detail: 'requester@example.com'
    },
    createdAt: NOW - 1000,
    expiresAt: NOW + 60_000
  }
}

function botRow(id: string, hostId: string, requests: readonly string[]): ActivityBotRow {
  const accessRequests = requests.map((suffix) => accessRequest(id, suffix))
  return {
    kind: 'bot',
    key: `${hostId}\nbot:${id}`,
    placeKey: hostId,
    computerKey: hostId,
    pairedHostId: hostId,
    executionHost: LOCAL_EXECUTION_HOST_ID,
    hostLabel: hostId,
    title: `Bot ${id}`,
    preview: '',
    age: '1m',
    unread: false,
    needsYou: accessRequests.length,
    activityAt: NOW - 1000,
    bot: makePhoneBot(id),
    dot: 'active',
    line: null,
    asking: true,
    accessRequests
  }
}

const agents: AgentListInput = {
  hosts: [{ id: 'h1' }, { id: 'h2' }],
  hostStates: { h1: 'connected', h2: 'connected' },
  worktreeInfo: {
    h1: { hostId: 'h1', totalWorktrees: 0, activeCount: 0, agents: [] },
    h2: { hostId: 'h2', totalWorktrees: 0, activeCount: 0, agents: [] }
  },
  now: NOW
}

describe('Activity bot filter', () => {
  const b1 = botRow('b1', 'h1', ['one'])
  const b2 = botRow('b2', 'h1', ['two', 'three', 'four'])
  const b3 = botRow('b3', 'h2', ['five', 'six'])
  const bots = [b1, b2, b3]

  const listKeys = (hostFilter: string | null, botFilter: readonly string[]) =>
    buildActivityList(agents, bots, () => [], {
      hostFilter,
      botFilter,
      botRows: bots,
      now: NOW
    }).entries.map((entry) => entry.key)

  it('counts only the selected computer and bots (1, 4, and other-computer example)', () => {
    expect(listKeys('h1', [])).toHaveLength(4)
    expect(listKeys('h1', [b1.key])).toHaveLength(1)
    expect(listKeys('h1', [b1.key, b2.key])).toHaveLength(4)
    expect(listKeys('h1', [b3.key])).toEqual([])
    expect(listKeys(null, [b1.key])).toHaveLength(1)
  })

  it('matches both filters without changing the bot requests', () => {
    expect(activityBotMatchesFilters(b1, 'h1', [])).toBe(true)
    expect(activityBotMatchesFilters(b1, 'h2', [])).toBe(false)
    expect(activityBotMatchesFilters(b1, 'h1', [b3.key])).toBe(false)
    expect(activitySelectedBotIdentities(bots, [b1.key, b3.key])?.size).toBe(2)
    expect(activitySelectedBotIdentities(bots, [])).toBeNull()
    expect(b1.accessRequests).toHaveLength(1)
    expect(b2.accessRequests).toHaveLength(3)
  })
})
