import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'

export function makeFolderWorkspaceFixture(
  overrides: Partial<FolderWorkspace> & { id: string; name: string; folderPath: string }
): FolderWorkspace {
  return {
    projectGroupId: 'bots-group',
    connectionId: null,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1000,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides
  }
}

export function makeTestBot(
  overrides: Partial<Bot> & { id: string; name: string; folder: string; folderWorkspaceId: string }
): Bot {
  return {
    hostId: 'local',
    agent: 'claude',
    avatar: 'avatar.png',
    paused: false,
    notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    google: true,
    projectId: 'proj-missing',
    skillProjects: ['repo-missing'],
    hostMcpServers: true,
    projectSecretGrants: ['API_SECRET'],
    chatSessionId: 'chat-home-1',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides
  }
}

export function makeTestSessionRecord(
  sessionId: string,
  overrides: {
    conversationName?: string
    location?: AgentSessionRecord['location']
  } = {}
): AgentSessionRecord {
  const lease = agentSessionLeaseFixture({
    sessionId,
    runtimeFence: 3,
    provenHandleLinkId: 'lnk-1',
    ownerProcess: {
      hostId: 'local',
      pid: 9999,
      processStartTimeMs: 1000,
      spawnToken: 'tok-src'
    },
    reservedSpawnToken: 'tok-src',
    leaseDeadlineAt: 2000,
    lastRenewedAt: 1500
  })
  const base = agentSessionRecordFixture(lease)
  return {
    ...base,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/Users/src/.claude' },
    providerHandleChain: [
      {
        linkId: 'lnk-1',
        handle: claudeProviderHandle('provider-sess-99', 'leaf-1'),
        origin: 'created',
        mintedAtFence: 3,
        observedAt: 1000
      }
    ],
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides
  }
}

export function makeTestAutomation(
  id: string,
  botId: string,
  overrides: Partial<Automation> = {}
): Automation {
  return {
    id,
    name: `Auto ${id}`,
    prompt: 'Run check',
    precheck: null,
    agentId: 'claude',
    workspaceId: 'fw-home-src',
    baseBranch: null,
    projectId: '',
    runContext: null,
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1000,
    timezone: 'Europe/Berlin',
    timezoneExplicit: true,
    enabled: true,
    workspaceMode: 'existing',
    reuseSession: false,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 60,
    createdAt: 1000,
    updatedAt: 1000,
    nextRunAt: 10_000,
    bot: { botId, runsIn: 'chat', resultsTo: 'chat' },
    ...overrides
  }
}

export function makeTestAutomationRun(
  overrides: Partial<AutomationRun> & {
    id: string
    automationId: string
    status: AutomationRun['status']
  }
): AutomationRun {
  return {
    title: 'Synthetic run',
    scheduledFor: 1000,
    trigger: 'scheduled',
    workspaceId: null,
    sessionKind: 'chat',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1000,
    dispatchedAt: 1000,
    createdAt: 1000,
    ...overrides
  }
}

export function makeTestWorktreeMeta(
  overrides: Partial<WorktreeMeta> & { displayName: string }
): WorktreeMeta {
  return {
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1000,
    ...overrides
  }
}
