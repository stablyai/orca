import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/bot-sidebar-view'
import type { BotGroup } from '../../../../src/shared/bots/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { composeWorktreeHostIdentity } from '../../../../src/shared/worktree/host-qualified-identity'
import { folderWorkspaceKey } from '../../../../src/shared/workspace/identity/workspace-scope'
import { buildHostBotSections } from '../../bots/host-bot-sections'
import { hostBotsKey } from '../../bots/host-bots-read'
import { phoneBotSchema, type PhoneBot } from '../../bots/host-bots-operations'
import type { KeptComputerBots } from '../../bots/kept-computer-bots'
import { NO_HOST_LIST_INPUT, HOST_LIST_TARGET } from '../../host-screen/catalog/host-list-queries'
import type { Translate } from '../../i18n/mobile-i18n'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { homeBotRows } from './home-bot-rows'
import {
  HOME_RELAYED_BOT_GROUPS_TIMEOUT_MS,
  homeBotsQuery,
  homeRelayedBotGroupsQuery,
  type HomeComputerBots
} from './home-bots-query'
import { bestHomeRoutes, foldComputerRead, type HomeComputerEntry } from './home-computer-record'
import { mergeHomeRelayedBotGroups, selectHomeRelayedGroupTargets } from './home-relayed-bot-groups'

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
      pairings: new Map(),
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
      pairings: new Map(),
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

  it('publishes paired computer bots and local groups without calling relayed bots.groups.list', async () => {
    const localBot = makeBot('b-local', 'LocalBot', 'fw-b-local')
    const serverBot = makeBot('b-srv', 'ServerBot', 'fw-b-srv')
    const localGroup = makeGroup('g-local', 'Local Room', 'fw-g-local', ['b-local'])
    const localKey = hostBotsKey('mac-1', LOCAL_EXECUTION_HOST_ID)
    const serverKey = hostBotsKey('mac-1', SERVER)

    const client = createFakeRpcClient({
      getGeneration: () => 1,
      getLastConnectedAt: () => 100
    })
    const seenGroupListHosts: unknown[] = []
    client.sendRequest = vi.fn(
      async (
        method: string,
        _params?: unknown,
        options?: SendRequestOptions
      ): Promise<RpcResponse> => {
        const execHost = options?.envelope?.executionHost
        if (method === 'status.get') {
          return {
            id: 'status-1',
            ok: true,
            result: {
              capabilities: [
                BOTS_MOBILE_RUNTIME_CAPABILITY,
                MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY
              ],
              hostDescriptor: { installationId: 'inst-mac' }
            }
          }
        }
        if (method === MOBILE_RELAY_HOSTS_LIST_METHOD) {
          return {
            id: 'relay-1',
            ok: true,
            result: {
              hosts: [
                {
                  hostId: SERVER,
                  label: 'Studio Mac',
                  health: 'available',
                  installationId: 'inst-studio',
                  relay: 'ready'
                }
              ]
            }
          }
        }
        if (method === 'bots.list') {
          return {
            id: `bots-${String(execHost ?? 'local')}`,
            ok: true,
            result: {
              botsEnabled: true,
              bots: execHost === SERVER ? [serverBot] : [localBot],
              hideBotCreatedWorkspaces: false,
              botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
              waits: {},
              needsYou: {}
            }
          }
        }
        if (method === 'bots.groups.list') {
          seenGroupListHosts.push(execHost)
          if (execHost === SERVER) {
            // A stalled relay would hang homeBotsQuery if it were awaited here.
            return await new Promise<RpcResponse>(() => {})
          }
          return { id: 'groups-local', ok: true, result: { groups: [localGroup] } }
        }
        if (method === 'bots.accessRequests.list') {
          return { id: 'access-1', ok: true, result: { requests: [] } }
        }
        return { id: 'other', ok: false, error: { code: 'method_not_found', message: method } }
      }
    )

    const read = await homeBotsQuery.fetch(
      client,
      HOST_LIST_TARGET,
      NO_HOST_LIST_INPUT,
      undefined,
      { live: false, previousFromStore: false, hostId: 'mac-1' }
    )

    expect(seenGroupListHosts).toEqual([undefined])
    expect(read.groupsByKey[localKey]).toEqual([localGroup])
    expect(serverKey in read.groupsByKey).toBe(false)
    expect(read.answers.map((entry) => entry.key)).toEqual([localKey, serverKey])
  })

  it('skips duplicate, direct-paired, switched-off, and empty relays when selecting relayed group targets', () => {
    const serverBot = makeBot('b-srv', 'ServerBot', 'fw-b-srv')
    const localKey1 = hostBotsKey('mac-1', LOCAL_EXECUTION_HOST_ID)
    const localKey2 = hostBotsKey('mac-2', LOCAL_EXECUTION_HOST_ID)
    const directKey = hostBotsKey('direct-srv', LOCAL_EXECUTION_HOST_ID)
    const offHostKey = hostBotsKey('mac-off', LOCAL_EXECUTION_HOST_ID)

    const winnerRelayHost: ExecutionHostId = 'runtime:winner-srv'
    const dupRelayHost: ExecutionHostId = 'runtime:dup-srv'
    const directRelayHost: ExecutionHostId = 'runtime:direct-srv'
    const emptyRelayHost: ExecutionHostId = 'runtime:empty-srv'
    const emptyWithKeptRelayHost: ExecutionHostId = 'runtime:empty-kept-srv'
    const offRelayHost: ExecutionHostId = 'runtime:off-srv'

    const mac1Read: HomeComputerBots = {
      answers: [
        {
          key: localKey1,
          pairedHostId: 'mac-1',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          installationId: 'inst-mac-1',
          answer: botsAnswer([])
        },
        {
          key: hostBotsKey('mac-1', winnerRelayHost),
          pairedHostId: 'mac-1',
          executionHost: winnerRelayHost,
          serverLabel: 'Winner Server',
          installationId: 'inst-winner',
          answer: botsAnswer([serverBot])
        },
        {
          key: hostBotsKey('mac-1', directRelayHost),
          pairedHostId: 'mac-1',
          executionHost: directRelayHost,
          serverLabel: 'Direct Server',
          installationId: 'inst-direct',
          answer: botsAnswer([serverBot])
        },
        {
          key: hostBotsKey('mac-1', emptyRelayHost),
          pairedHostId: 'mac-1',
          executionHost: emptyRelayHost,
          serverLabel: 'Empty Server',
          installationId: 'inst-empty',
          answer: botsAnswer([])
        },
        {
          key: hostBotsKey('mac-1', emptyWithKeptRelayHost),
          pairedHostId: 'mac-1',
          executionHost: emptyWithKeptRelayHost,
          serverLabel: 'Empty Kept Server',
          installationId: 'inst-empty-kept',
          answer: botsAnswer([])
        }
      ],
      groupsByKey: { [localKey1]: [] },
      accessRequests: {},
      epoch: 'epoch-1',
      readAt: 2000
    }
    const mac2Read: HomeComputerBots = {
      answers: [
        {
          key: localKey2,
          pairedHostId: 'mac-2',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          installationId: 'inst-mac-2',
          answer: botsAnswer([])
        },
        {
          key: hostBotsKey('mac-2', dupRelayHost),
          pairedHostId: 'mac-2',
          executionHost: dupRelayHost,
          serverLabel: 'Winner Server via Mac 2',
          installationId: 'inst-winner',
          answer: botsAnswer([serverBot])
        }
      ],
      groupsByKey: { [localKey2]: [] },
      accessRequests: {},
      epoch: 'epoch-2',
      readAt: 1000
    }
    const directRead: HomeComputerBots = {
      answers: [
        {
          key: directKey,
          pairedHostId: 'direct-srv',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          installationId: 'inst-direct',
          answer: botsAnswer([serverBot])
        }
      ],
      groupsByKey: { [directKey]: [] },
      accessRequests: {},
      epoch: 'epoch-3',
      readAt: 1000
    }
    const macOffRead: HomeComputerBots = {
      answers: [
        {
          key: offHostKey,
          pairedHostId: 'mac-off',
          executionHost: LOCAL_EXECUTION_HOST_ID,
          installationId: 'inst-mac-off',
          answer: { ...botsAnswer([]), enabled: false }
        },
        {
          key: hostBotsKey('mac-off', offRelayHost),
          pairedHostId: 'mac-off',
          executionHost: offRelayHost,
          serverLabel: 'Switched-off Server',
          installationId: 'inst-off',
          answer: botsAnswer([serverBot])
        }
      ],
      groupsByKey: { [offHostKey]: [] },
      accessRequests: {},
      epoch: 'epoch-4',
      readAt: 1000
    }

    const emptyKeptKey = hostBotsKey('mac-1', emptyWithKeptRelayHost)
    const targets = selectHomeRelayedGroupTargets({
      hosts: [{ id: 'mac-1' }, { id: 'mac-2' }, { id: 'direct-srv' }, { id: 'mac-off' }],
      hostStates: {
        'mac-1': 'connected',
        'mac-2': 'connected',
        'direct-srv': 'connected',
        'mac-off': 'connected'
      },
      unreachableHosts: new Set(),
      botsByHost: {
        'mac-1': mac1Read,
        'mac-2': mac2Read,
        'direct-srv': directRead,
        'mac-off': macOffRead
      },
      freshHosts: new Set(['mac-1', 'mac-2', 'direct-srv', 'mac-off']),
      kept: {
        'mac-1': {
          answers: [],
          groupsByKey: {
            [emptyKeptKey]: [makeGroup('g-stale', 'Stale Room', 'fw-g-stale', ['b-old'])]
          },
          lastActivity: {}
        }
      },
      hydrated: new Set(['mac-1', 'mac-2', 'direct-srv', 'mac-off']),
      pairings: new Map()
    })

    expect(targets).toEqual([
      {
        key: hostBotsKey('mac-1', winnerRelayHost),
        pairedHostId: 'mac-1',
        executionHost: winnerRelayHost
      },
      {
        key: emptyKeptKey,
        pairedHostId: 'mac-1',
        executionHost: emptyWithKeptRelayHost
      }
    ])
  })

  it('fetches relayed bot groups with bounded timeout, signals only on relayHostsChanged, and merges resolved rooms into Home rows', async () => {
    expect(homeRelayedBotGroupsQuery.signal?.events).toEqual(['relayHostsChanged'])
    expect(homeRelayedBotGroupsQuery.retry).toBe(false)

    const localBot = makeBot('b-local', 'LocalBot', 'fw-b-local')
    const serverBot = makeBot('b-srv', 'ServerBot', 'fw-b-srv')
    const localGroup = makeGroup('g-local', 'Local Room', 'fw-g-local', ['b-local'])
    const serverGroup = makeGroup('g-srv', 'Studio Room', 'fw-g-srv', ['b-srv'])
    const localKey = hostBotsKey('mac-1', LOCAL_EXECUTION_HOST_ID)
    const serverKey = hostBotsKey('mac-1', SERVER)

    const client = createFakeRpcClient({
      getGeneration: () => 2,
      getLastConnectedAt: () => 500
    })
    const seenOptions: (SendRequestOptions | undefined)[] = []
    client.sendRequest = vi.fn(
      async (
        _method: string,
        _params?: unknown,
        options?: SendRequestOptions
      ): Promise<RpcResponse> => {
        seenOptions.push(options)
        return { id: 'groups-srv', ok: true, result: { groups: [serverGroup] } }
      }
    )

    const relayed = await homeRelayedBotGroupsQuery.fetch(
      client,
      { exec: SERVER },
      NO_HOST_LIST_INPUT,
      undefined,
      { live: false, previousFromStore: false, hostId: 'mac-1' }
    )
    expect(seenOptions).toEqual([
      { timeoutMs: HOME_RELAYED_BOT_GROUPS_TIMEOUT_MS, envelope: { executionHost: SERVER } }
    ])
    expect(relayed.groups).toEqual([serverGroup])

    const rawRead: HomeComputerBots = {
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
      groupsByKey: { [localKey]: [localGroup] },
      accessRequests: {},
      epoch: relayed.epoch,
      readAt: 1000
    }

    const targets = [{ key: serverKey, pairedHostId: 'mac-1', executionHost: SERVER }]
    // Stale-epoch relayed answers are ignored.
    const ignored = mergeHomeRelayedBotGroups({
      reads: { 'mac-1': rawRead },
      freshHosts: new Set(['mac-1']),
      targets,
      results: [{ ...relayed, epoch: 'older-epoch' }]
    })
    expect(serverKey in (ignored['mac-1']?.groupsByKey ?? {})).toBe(false)

    // Matching-epoch relayed answers merge into reads and render as Home rows.
    const merged = mergeHomeRelayedBotGroups({
      reads: { 'mac-1': rawRead },
      freshHosts: new Set(['mac-1']),
      targets,
      results: [relayed]
    })
    expect(serverKey in (merged['mac-1']?.groupsByKey ?? {})).toBe(true)
    expect(merged['mac-1']?.groupsByKey[serverKey]).toEqual([serverGroup])

    const rows = homeBotRows({
      hosts: [{ id: 'mac-1', name: 'My Mac' }],
      hostStates: { 'mac-1': 'connected' },
      unreachableHosts: new Set(),
      botsByHost: merged,
      freshHosts: new Set(['mac-1']),
      kept: {},
      hydrated: new Set(['mac-1']),
      pairings: new Map(),
      worktreeInfo: {},
      now: 2000,
      t
    }).rows.filter((row) => row.kind === 'group')

    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: 'Local Room',
          pairedHostId: 'mac-1',
          executionHost: LOCAL_EXECUTION_HOST_ID
        }),
        expect.objectContaining({
          title: 'Studio Room',
          pairedHostId: 'mac-1',
          executionHost: SERVER,
          hostLabel: 'Studio Mac'
        })
      ])
    )
  })
})

describe('copies of one store on Home', () => {
  const clone = (desk: string, runtimeId: string | undefined, room: string): HomeComputerBots => {
    const key = hostBotsKey(desk, SERVER)
    return {
      answers: [
        {
          key,
          pairedHostId: desk,
          executionHost: SERVER,
          serverLabel: `Clone via ${desk}`,
          installationId: 'inst-clone',
          ...(runtimeId ? { runtimeId } : {}),
          answer: botsAnswer([makeBot('b-1', 'Builder', 'fw-b-1')])
        }
      ],
      groupsByKey: { [key]: [makeGroup('g-1', room, 'fw-g-1', ['b-1'])] },
      accessRequests: {},
      epoch: `epoch-${desk}`,
      readAt: { 'desk-a': 1000, 'desk-b': 1001 }[desk] ?? 1002
    }
  }

  // Desk C is an older desktop naming no process; its newer rooms could be either copy's.
  it('lists two running copies apart, each with its own rows and rooms', () => {
    const desks = ['desk-a', 'desk-b', 'desk-c']
    const rows = homeBotRows({
      hosts: desks.map((id) => ({ id, name: id })),
      hostStates: Object.fromEntries(desks.map((id) => [id, 'connected' as const])),
      unreachableHosts: new Set(),
      botsByHost: {
        'desk-a': clone('desk-a', 'rt-1', 'Room A'),
        'desk-b': clone('desk-b', 'rt-2', 'Room B'),
        'desk-c': clone('desk-c', undefined, 'Room C')
      },
      freshHosts: new Set(desks),
      kept: {},
      hydrated: new Set(desks),
      pairings: new Map(),
      worktreeInfo: {},
      now: 2000,
      t
    }).rows
    expect(rows.filter((row) => row.kind === 'bot')).toHaveLength(2)
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length)
    expect(
      rows
        .filter((row) => row.kind === 'group')
        .map((row) => [row.pairedHostId, row.title])
        .sort()
    ).toEqual([
      ['desk-a', 'Room A'],
      ['desk-b', 'Room B']
    ])
  })

  it('never lists a restarted copy beside a route still naming its old process', () => {
    const route = (
      desk: string,
      runtimeId: string,
      mode: HomeComputerEntry['mode'],
      answer: HomeComputerEntry['answer']
    ): HomeComputerEntry => ({
      key: hostBotsKey(desk, SERVER),
      pairedHostId: desk,
      executionHost: SERVER,
      installationId: 'inst-clone',
      runtimeId,
      readAt: 1,
      answer,
      mode
    })
    const live = route('desk-b', 'rt-new', 'live', botsAnswer([]))
    for (const stale of [
      route('desk-a', 'rt-old', 'offline', botsAnswer([])),
      route('desk-a', 'rt-old', 'live', { kind: 'unreadable' })
    ]) {
      expect(bestHomeRoutes([stale, live])).toEqual([live])
      expect(bestHomeRoutes([live, stale])).toEqual([live])
    }
  })
})
