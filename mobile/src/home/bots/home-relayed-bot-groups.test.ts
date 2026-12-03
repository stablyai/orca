import { describe, expect, it } from 'vitest'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/bot-sidebar-view'
import type { BotGroup } from '../../../../src/shared/bots/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../../src/shared/worktree/host-qualified-identity'
import { folderWorkspaceKey } from '../../../../src/shared/workspace/identity/workspace-scope'
import { buildHostBotSections } from '../../bots/host-bot-sections'
import { hostBotsKey } from '../../bots/host-bots-read'
import { phoneBotSchema, type PhoneBot } from '../../bots/host-bots-operations'
import type { KeptComputerBots } from '../../bots/kept-computer-bots'
import type { Translate } from '../../i18n/mobile-i18n'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { homeBotRows } from './home-bot-rows'
import type { HomeComputerBots } from './home-bots-query'
import { foldComputerRead } from './home-computer-record'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only invoke t(key, fallback).
const t = ((_key: string, fallback: string) => fallback) as Translate
const SERVER: ExecutionHostId = 'runtime:studio-mac'

function makeBot(id: string, name: string, folderWorkspaceId: string): PhoneBot {
  return phoneBotSchema.parse({
    id,
    name,
    folder: name.toLowerCase(),
    folderWorkspaceId,
    agent: 'claude',
    paused: false,
    avatar: null,
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: null,
    google: false
  })
}

function makeGroup(
  id: string,
  name: string,
  folderWorkspaceId: string,
  botIds: string[]
): BotGroup {
  return {
    id,
    name,
    hostId: 'local',
    revision: 1,
    folder: name.toLowerCase(),
    folderWorkspaceId,
    createdAt: 1,
    members: botIds.map((botId) => ({ botId, sessionId: `session-${botId}` })),
    formerSessionIds: [],
    replyMode: { kind: 'all' }
  }
}

function botsAnswer(bots: PhoneBot[]) {
  return {
    kind: 'bots' as const,
    bots,
    hideBotCreated: false,
    view: DEFAULT_BOT_SIDEBAR_VIEW,
    enabled: true,
    takesCreate: true,
    takesTemplates: true,
    waits: {},
    needsYou: {}
  }
}

function makeFolderRow(worktreeId: string, hostId?: ExecutionHostId): Worktree {
  return {
    worktreeId,
    workspaceKind: 'folder-workspace',
    displayName: worktreeId,
    repoId: worktreeId,
    repo: worktreeId,
    branch: '',
    path: `/${worktreeId}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    ...(hostId ? { hostId } : {})
  }
}

describe('relayed bot groups across Home and Host lists', () => {
  it('lists relayed server bot groups alongside local groups on Home and deduplicates direct+relayed installs', () => {
    const localBot = makeBot('b-local', 'LocalBot', 'fw-b-local')
    const serverBot = makeBot('b-srv', 'ServerBot', 'fw-b-srv')
    const localGroup = makeGroup('g-local', 'Local Room', 'fw-g-local', ['b-local'])
    const serverGroup = makeGroup('g-srv', 'Studio Room', 'fw-g-srv', ['b-srv'])
    const localKey = hostBotsKey('mac-1', LOCAL_EXECUTION_HOST_ID)
    const serverKey = hostBotsKey('mac-1', SERVER)
    const read: HomeComputerBots = {
      answers: [
        {
          key: localKey,
          pairedHostId: 'mac-1',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          installationId: 'inst-mac',
          answer: botsAnswer([localBot])
        },
        {
          key: serverKey,
          pairedHostId: 'mac-1',
          executionHost: SERVER,
          serverLabel: 'Studio Mac',
          installationId: 'inst-studio',
          answer: botsAnswer([serverBot])
        }
      ],
      groupsByKey: {
        [localKey]: [localGroup],
        [serverKey]: [serverGroup]
      },
      accessRequests: {},
      epoch: 'epoch-1',
      readAt: 1000
    }

    const result = homeBotRows({
      hosts: [{ id: 'mac-1', name: 'My Mac' }],
      hostStates: { 'mac-1': 'connected' },
      unreachableHosts: new Set(),
      botsByHost: { 'mac-1': read },
      freshHosts: new Set(['mac-1']),
      kept: {},
      hydrated: new Set(['mac-1']),
      worktreeInfo: {},
      now: 2000,
      t
    })

    const groupRows = result.rows.filter((row) => row.kind === 'group')
    expect(groupRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: 'Local Room',
          pairedHostId: 'mac-1',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          hostLabel: 'My Mac'
        }),
        expect.objectContaining({
          title: 'Studio Room',
          pairedHostId: 'mac-1',
          executionHost: SERVER,
          hostLabel: 'Studio Mac'
        })
      ])
    )
    expect(groupRows).toHaveLength(2)

    // When Studio Mac is also paired directly, bestHomeRoutes picks the direct route and lists the group once.
    const directKey = hostBotsKey('studio-direct', LOCAL_EXECUTION_HOST_ID)
    const directRead: HomeComputerBots = {
      answers: [
        {
          key: directKey,
          pairedHostId: 'studio-direct',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          installationId: 'inst-studio',
          answer: botsAnswer([serverBot])
        }
      ],
      groupsByKey: { [directKey]: [serverGroup] },
      accessRequests: {},
      epoch: 'epoch-2',
      readAt: 1000
    }
    const deduped = homeBotRows({
      hosts: [
        { id: 'mac-1', name: 'My Mac' },
        { id: 'studio-direct', name: 'Studio Mac' }
      ],
      hostStates: { 'mac-1': 'connected', 'studio-direct': 'connected' },
      unreachableHosts: new Set(),
      botsByHost: { 'mac-1': read, 'studio-direct': directRead },
      freshHosts: new Set(['mac-1', 'studio-direct']),
      kept: {},
      hydrated: new Set(['mac-1', 'studio-direct']),
      worktreeInfo: {},
      now: 2000,
      t
    })
    const studioGroups = deduped.rows.filter(
      (row) => row.kind === 'group' && row.group.id === 'g-srv'
    )
    expect(studioGroups).toHaveLength(1)
    expect(studioGroups[0]).toMatchObject({
      pairedHostId: 'studio-direct',
      executionHost: LOCAL_EXECUTION_HOST_ID
    })
  })

  it('preserves kept relayed groups across offline/failed reads and drops removed servers', () => {
    const localKey = hostBotsKey('mac-1', LOCAL_EXECUTION_HOST_ID)
    const serverKey = hostBotsKey('mac-1', SERVER)
    const serverGroup = makeGroup('g-srv', 'Studio Room', 'fw-g-srv', ['b-srv'])
    const kept: KeptComputerBots = {
      answers: [
        {
          key: localKey,
          pairedHostId: 'mac-1',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          readAt: 100,
          answer: botsAnswer([])
        },
        {
          key: serverKey,
          pairedHostId: 'mac-1',
          executionHost: SERVER,
          serverLabel: 'Studio Mac',
          readAt: 100,
          answer: botsAnswer([makeBot('b-srv', 'ServerBot', 'fw-b-srv')])
        }
      ],
      groupsByKey: {
        [localKey]: [],
        [serverKey]: [serverGroup]
      },
      lastActivity: {}
    }

    // Relayed server goes unreachable: its kept groups remain under its key.
    const offlineFold = foldComputerRead('mac-1', kept, {
      answers: [
        {
          key: localKey,
          pairedHostId: 'mac-1',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          answer: botsAnswer([])
        },
        {
          key: serverKey,
          pairedHostId: 'mac-1',
          executionHost: SERVER,
          serverLabel: 'Studio Mac',
          answer: { kind: 'unreachable' }
        }
      ],
      groupsByKey: { [localKey]: [] },
      accessRequests: {},
      epoch: 'e2',
      readAt: 200
    })
    expect(offlineFold.groupsByKey[serverKey]).toEqual([serverGroup])

    // Replacement server with a different installationId never inherits the previous server's rooms.
    const keptWithInstall: KeptComputerBots = {
      ...kept,
      answers: kept.answers.map((entry) =>
        entry.key === serverKey ? { ...entry, installationId: 'inst-old' } : entry
      )
    }
    // Failed read with no installationId (e.g. status call failed) retains cached groups; a different id discards them.
    const unknownInstallFail = foldComputerRead('mac-1', keptWithInstall, {
      answers: [
        {
          key: localKey,
          pairedHostId: 'mac-1',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          answer: { kind: 'unreadable' }
        },
        {
          key: serverKey,
          pairedHostId: 'mac-1',
          executionHost: SERVER,
          serverLabel: 'Studio Mac',
          answer: { kind: 'unreachable' }
        }
      ],
      groupsByKey: {},
      accessRequests: {},
      epoch: 'e3b',
      readAt: 350
    })
    expect(unknownInstallFail.groupsByKey[serverKey]).toEqual([serverGroup])

    const replacedFold = foldComputerRead('mac-1', keptWithInstall, {
      answers: [
        {
          key: localKey,
          pairedHostId: 'mac-1',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          answer: botsAnswer([])
        },
        {
          key: serverKey,
          pairedHostId: 'mac-1',
          executionHost: SERVER,
          serverLabel: 'New Studio',
          installationId: 'inst-new',
          answer: { kind: 'unreachable' }
        }
      ],
      groupsByKey: { [localKey]: [] },
      accessRequests: {},
      epoch: 'e4',
      readAt: 400
    })
    expect(replacedFold.groupsByKey[serverKey]).toBeUndefined()

    // Good relay inventory without the server drops its kept groups.
    const removedFold = foldComputerRead('mac-1', kept, {
      answers: [
        {
          key: localKey,
          pairedHostId: 'mac-1',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          answer: botsAnswer([])
        }
      ],
      groupsByKey: { [localKey]: [] },
      accessRequests: {},
      epoch: 'e3',
      readAt: 300
    })
    expect(removedFold.groupsByKey[serverKey]).toBeUndefined()
  })

  it('lists a relayed server group in the Host screen Bots section with server pill and hides its folder home', () => {
    const serverBot = makeBot('b-srv', 'ServerBot', 'fw-b-srv')
    const serverGroup = makeGroup('g-srv', 'Studio Room', 'fw-g-srv', ['b-srv'])
    const botHomeRow = makeFolderRow(folderWorkspaceKey('fw-b-srv'), SERVER)
    const groupHomeRow = makeFolderRow(folderWorkspaceKey('fw-g-srv'), SERVER)

    const result = buildHostBotSections({
      rows: [botHomeRow, groupHomeRow],
      listings: [
        {
          kind: 'listed',
          hostId: SERVER,
          hostLabel: 'Studio Mac',
          bots: [serverBot],
          groups: [serverGroup],
          hideBotCreated: false,
          view: DEFAULT_BOT_SIDEBAR_VIEW,
          workspaceLineage: {},
          worktreeLineage: {}
        }
      ],
      collapsedGroups: new Set(),
      repoHostIdByRepoId: new Map(),
      search: '',
      drawRow: (row) => ({ row, view: {} }),
      pairedHostId: 'mac-1',
      chatTrees: new Map(),
      chatFolds: {},
      chatSteps: {},
      t
    })

    const groupItem = result.sections[0]?.data.find((item) => item.view.botGroupFacts)
    expect(groupItem?.row.displayName).toBe('Studio Room')
    expect(groupItem?.view.botGroupFacts?.host).toEqual({ id: SERVER, label: 'Studio Mac' })
    expect(
      result.listedIdentities.has(composeWorktreeHostIdentity(SERVER, groupHomeRow.worktreeId))
    ).toBe(true)
  })
})
