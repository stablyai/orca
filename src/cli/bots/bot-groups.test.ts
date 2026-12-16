import { describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  RuntimeClientError,
  RuntimeRpcFailureError,
  type RuntimeCallOptions
} from '../runtime/connection/types'
import {
  BOT_GROUPS_UNSUPPORTED_MESSAGE,
  listBotGroups,
  readHostBotGroups,
  type BotGroupsRpcClient,
  type BotGroupsRpcMethodMap
} from './bot-groups'
import { formatBotGroupList } from './bot-groups-format'

function rpcSuccess<T>(result: T, runtimeId = 'rt-local'): RuntimeRpcSuccess<T> {
  return { id: 'req-1', ok: true, result, _meta: { runtimeId } }
}

type FakeHandlers = {
  [M in keyof BotGroupsRpcMethodMap]?: (
    options?: RuntimeCallOptions
  ) => Promise<RuntimeRpcSuccess<BotGroupsRpcMethodMap[M]>>
}

function createFakeClient(
  handlers: FakeHandlers,
  options: { isRemote?: boolean; environmentSelector?: string | null } = {}
): { client: BotGroupsRpcClient; calls: unknown[][] } {
  const calls: unknown[][] = []
  const client: BotGroupsRpcClient = {
    isRemote: options.isRemote ?? false,
    environmentSelector: options.environmentSelector ?? null,
    userDataPath: '/tmp/orca-test-unused',
    async call<M extends keyof BotGroupsRpcMethodMap>(
      method: M,
      ...rest: [params?: undefined, options?: RuntimeCallOptions]
    ): Promise<RuntimeRpcSuccess<BotGroupsRpcMethodMap[M]>> {
      calls.push([method, ...rest])
      const handler = handlers[method]
      if (!handler) {
        throw new Error(`Unexpected RPC call: ${method}`)
      }
      return await handler(rest[1])
    }
  }
  return { client, calls }
}

describe('orca bot group list', () => {
  it('projects only safe metadata, resolves local and remote members, and omits private fields', async () => {
    const rawGroup: BotGroup = {
      id: 'grp-ops',
      name: 'Release Crew',
      hostId: 'local',
      revision: 3,
      folder: 'group-secret-folder',
      folderWorkspaceId: 'folder:/private/path/group-secret-folder',
      createdAt: 1_700_000_000_000,
      members: [
        { botId: 'bot-lead', sessionId: 'bot-group-member-session-lead' },
        { botId: 'bot-paused', sessionId: 'bot-group-member-session-paused' },
        { botId: 'bot-deleted', sessionId: 'bot-group-member-session-deleted' }
      ],
      remoteMembers: [
        {
          environmentId: 'env-win',
          botId: 'bot-remote',
          chatSessionId: 'remote-chat-session-secret',
          computer: 'Build-Win',
          joinedAfter: 4,
          name: 'Builder',
          avatar: null,
          agent: 'codex'
        }
      ],
      formerSessionIds: ['bot-group-member-former-secret'],
      threads: [
        {
          id: 'thread-1',
          createdAt: 1_700_000_001_000,
          members: [{ botId: 'bot-lead', sessionId: 'thread-session-secret' }],
          formerSessionIds: ['thread-former-secret'],
          title: 'SECRET_THREAD_TITLE'
        }
      ],
      replyMode: { kind: 'bot', botId: 'bot-lead' },
      latest: {
        authorName: 'Owner',
        text: 'SECRET_PREVIEW_TEXT',
        at: 1_700_000_002_000
      }
    }

    const bots = [
      { id: 'bot-lead', name: 'Coordinator', agent: 'claude' as const, paused: false },
      { id: 'bot-paused', name: 'Watcher', agent: 'codex' as const, paused: true }
    ]

    const { client, calls } = createFakeClient({
      'bots.groups.list': async () => rpcSuccess({ groups: [rawGroup] }, 'rt-local'),
      'bots.list': async () => rpcSuccess({ bots }, 'rt-local'),
      'status.get': async () => rpcSuccess({ runtimeId: 'rt-local', machineName: 'Workstation' })
    })

    const response = await readHostBotGroups(client, { kind: 'local' })

    // Params-less methods must not pass `{}` or extra arguments.
    expect(calls).toEqual([['bots.groups.list'], ['bots.list'], ['status.get']])
    expect(response.result).toEqual({
      hosts: [
        {
          kind: 'local',
          machineName: 'Workstation',
          runtimeId: 'rt-local',
          status: 'ok',
          groupCount: 1
        }
      ],
      groups: [
        {
          id: 'grp-ops',
          name: 'Release Crew',
          host: {
            kind: 'local',
            machineName: 'Workstation',
            runtimeId: 'rt-local'
          },
          replyMode: { kind: 'bot', botId: 'bot-lead', botName: 'Coordinator' },
          members: [
            { botId: 'bot-lead', name: 'Coordinator', agent: 'claude' },
            { botId: 'bot-paused', name: 'Watcher', agent: 'codex', paused: true },
            { botId: 'bot-deleted', name: null, agent: null }
          ],
          remoteMembers: [
            {
              environmentId: 'env-win',
              computer: 'Build-Win',
              botId: 'bot-remote',
              name: 'Builder',
              agent: 'codex'
            }
          ],
          threadCount: 1
        }
      ],
      unreachable: []
    })

    const formatted = formatBotGroupList(response.result)
    expect(formatted).toBe(
      [
        'Release Crew  id: grp-ops',
        '  Host: local (Workstation)',
        '  Reply mode: bot:Coordinator (bot-lead)',
        '  Members: Coordinator (claude), Watcher (codex, paused), bot:bot-deleted',
        '  Remote members: Builder (codex, on Build-Win)',
        '  Threads: 1'
      ].join('\n')
    )

    const serialized = `${JSON.stringify(response.result)}\n${formatted}`
    for (const forbidden of [
      'SECRET_PREVIEW_TEXT',
      'SECRET_THREAD_TITLE',
      'bot-group-member-session-lead',
      'bot-group-member-session-paused',
      'bot-group-member-session-deleted',
      'bot-group-member-former-secret',
      'remote-chat-session-secret',
      'thread-session-secret',
      'thread-former-secret',
      'group-secret-folder',
      'folderWorkspaceId',
      'formerSessionIds',
      'chatSessionId'
    ]) {
      expect(serialized).not.toContain(forbidden)
    }
  })

  it('keeps the group runtime identity when enrichment comes from a newer runtime', async () => {
    const group: BotGroup = {
      id: 'grp-before-restart',
      name: 'Release Crew',
      hostId: 'local',
      revision: 1,
      folder: 'release',
      folderWorkspaceId: 'folder:/release',
      createdAt: 1_700_000_000_000,
      members: [{ botId: 'bot-lead', sessionId: 'session-before-restart' }],
      replyMode: { kind: 'bot', botId: 'bot-lead' }
    }
    const { client } = createFakeClient({
      'bots.groups.list': async () => rpcSuccess({ groups: [group] }, 'rt-before'),
      'bots.list': async () =>
        rpcSuccess(
          { bots: [{ id: 'bot-lead', name: 'New lead', agent: 'codex', paused: false }] },
          'rt-after'
        ),
      'status.get': async () =>
        rpcSuccess({ runtimeId: 'rt-after', machineName: 'New host' }, 'rt-after')
    })

    const response = await readHostBotGroups(client, { kind: 'local' })

    expect(response._meta.runtimeId).toBe('rt-before')
    expect(response.result).toEqual({
      hosts: [{ kind: 'local', runtimeId: 'rt-before', status: 'ok', groupCount: 1 }],
      groups: [
        {
          id: 'grp-before-restart',
          name: 'Release Crew',
          host: { kind: 'local', runtimeId: 'rt-before' },
          replyMode: { kind: 'bot', botId: 'bot-lead', botName: null },
          members: [{ botId: 'bot-lead', name: null, agent: null }],
          remoteMembers: [],
          threadCount: 0
        }
      ],
      unreachable: []
    })
  })

  it('distinguishes empty groups from incompatible runtimes and connection errors', async () => {
    const empty = createFakeClient({
      'bots.groups.list': async () => rpcSuccess({ groups: [] }, 'rt-empty'),
      'status.get': async () =>
        rpcSuccess({ runtimeId: 'rt-empty', machineName: 'DevBox' }, 'rt-empty')
    })
    const emptyResponse = await readHostBotGroups(empty.client, { kind: 'local' })
    expect(emptyResponse.result).toEqual({
      hosts: [
        {
          kind: 'local',
          machineName: 'DevBox',
          runtimeId: 'rt-empty',
          status: 'ok',
          groupCount: 0
        }
      ],
      groups: [],
      unreachable: []
    })
    expect(formatBotGroupList(emptyResponse.result)).toBe('No bot groups on local (DevBox).')

    const unsupported = createFakeClient({
      'bots.groups.list': async () => {
        throw new RuntimeRpcFailureError({
          id: 'req-old',
          ok: false,
          error: { code: 'method_not_found', message: 'Unknown method: bots.groups.list' }
        })
      }
    })
    await expect(readHostBotGroups(unsupported.client, { kind: 'local' })).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })

    const unreachable = createFakeClient({
      'bots.groups.list': async () => {
        throw new RuntimeClientError('runtime_unavailable', 'Orca runtime is not running')
      }
    })
    await expect(readHostBotGroups(unreachable.client, { kind: 'local' })).rejects.toMatchObject({
      code: 'runtime_unavailable'
    })
  })

  it('aggregates local and paired servers, separating ok-empty, unreachable, and unsupported hosts', async () => {
    const localGroup: BotGroup = {
      id: 'grp-local',
      name: 'Core',
      hostId: 'local',
      revision: 1,
      folder: 'core-secret-folder',
      folderWorkspaceId: 'folder:/private/core',
      createdAt: 1_700_000_000_000,
      members: [{ botId: 'bot-1', sessionId: 'session-secret-1' }],
      replyMode: { kind: 'all' }
    }
    const local = createFakeClient({
      'bots.groups.list': async () => rpcSuccess({ groups: [localGroup] }, 'rt-local'),
      'bots.list': async () =>
        rpcSuccess({ bots: [{ id: 'bot-1', name: 'Lead', agent: 'claude', paused: false }] }),
      'status.get': async () => rpcSuccess({ runtimeId: 'rt-local', machineName: 'Desk' })
    })
    const pairedEmpty = createFakeClient(
      {
        'bots.groups.list': async () => rpcSuccess({ groups: [] }, 'rt-win'),
        'status.get': async () =>
          rpcSuccess({ runtimeId: 'rt-win', machineName: 'WinHost' }, 'rt-win')
      },
      { isRemote: true, environmentSelector: 'env-win' }
    )
    const pairedOffline = createFakeClient(
      {
        'bots.groups.list': async () => {
          throw new RuntimeClientError('runtime_unavailable', 'Connection refused')
        }
      },
      { isRemote: true, environmentSelector: 'env-offline' }
    )
    const pairedOld = createFakeClient(
      {
        'bots.groups.list': async () => {
          throw new RuntimeRpcFailureError({
            id: 'req-old',
            ok: false,
            error: { code: 'method_not_found', message: 'Unknown method: bots.groups.list' }
          })
        }
      },
      { isRemote: true, environmentSelector: 'env-old' }
    )

    const byEnv: Record<string, BotGroupsRpcClient> = {
      'env-win': pairedEmpty.client,
      'env-offline': pairedOffline.client,
      'env-old': pairedOld.client
    }

    const response = await listBotGroups(
      { flags: new Map(), client: local.client },
      {
        listPairedEnvironments: async () => [
          { id: 'env-win', name: 'BuildWin' },
          { id: 'env-offline', name: 'OfflineBox' },
          { id: 'env-old', name: 'LegacyBox' }
        ],
        createClient: (_userDataPath, _timeoutMs, environmentId) => {
          const client = byEnv[environmentId]
          if (!client) {
            throw new Error(`Unexpected environment id: ${environmentId}`)
          }
          return client
        }
      }
    )

    expect(response.result).toEqual({
      hosts: [
        { kind: 'local', machineName: 'Desk', runtimeId: 'rt-local', status: 'ok', groupCount: 1 },
        {
          kind: 'environment',
          environment: 'BuildWin',
          environmentId: 'env-win',
          machineName: 'WinHost',
          runtimeId: 'rt-win',
          status: 'ok',
          groupCount: 0
        },
        {
          kind: 'environment',
          environment: 'OfflineBox',
          environmentId: 'env-offline',
          status: 'unreachable',
          error: 'Connection refused'
        },
        {
          kind: 'environment',
          environment: 'LegacyBox',
          environmentId: 'env-old',
          status: 'unsupported',
          error: BOT_GROUPS_UNSUPPORTED_MESSAGE
        }
      ],
      groups: [
        {
          id: 'grp-local',
          name: 'Core',
          host: { kind: 'local', machineName: 'Desk', runtimeId: 'rt-local' },
          replyMode: { kind: 'all' },
          members: [{ botId: 'bot-1', name: 'Lead', agent: 'claude' }],
          remoteMembers: [],
          threadCount: 0
        }
      ],
      unreachable: [
        {
          kind: 'environment',
          environment: 'OfflineBox',
          environmentId: 'env-offline',
          status: 'unreachable',
          error: 'Connection refused'
        },
        {
          kind: 'environment',
          environment: 'LegacyBox',
          environmentId: 'env-old',
          status: 'unsupported',
          error: BOT_GROUPS_UNSUPPORTED_MESSAGE
        }
      ]
    })

    expect(formatBotGroupList(response.result)).toBe(
      [
        'Core  id: grp-local\n  Host: local (Desk)\n  Reply mode: all\n  Members: Lead (claude)\n  Threads: 0',
        "OfflineBox: not reachable now, so its bot groups aren't listed (Connection refused).",
        `LegacyBox: does not support listing bot groups (${BOT_GROUPS_UNSUPPORTED_MESSAGE}).`
      ].join('\n\n')
    )
  })

  it('reports a paired host as unreachable when its status read runs past the deadline', async () => {
    vi.useFakeTimers()
    try {
      const local = createFakeClient({
        'bots.groups.list': async () => rpcSuccess({ groups: [] }),
        'status.get': async () => rpcSuccess({ runtimeId: 'rt-local', machineName: 'Desk' })
      })
      const paired = createFakeClient({
        'bots.groups.list': async () => rpcSuccess({ groups: [] }, 'rt-paired'),
        'status.get': (options) =>
          new Promise((_, reject) => {
            options?.signal?.addEventListener(
              'abort',
              () => reject(new RuntimeClientError('runtime_timeout', 'No host status')),
              { once: true }
            )
          })
      })
      const reading = listBotGroups(
        { flags: new Map(), client: local.client },
        {
          listPairedEnvironments: async () => [{ id: 'env-slow', name: 'SlowHost' }],
          createClient: () => paired.client,
          timeoutMs: 10
        }
      )
      await vi.runAllTimersAsync()
      const { result } = await reading
      expect(result.hosts[1]).toEqual({
        kind: 'environment',
        environment: 'SlowHost',
        environmentId: 'env-slow',
        status: 'unreachable',
        error: 'Timed out after 10ms'
      })
      expect(result.unreachable).toEqual([result.hosts[1]])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps explicit --environment local strictly local and throws on explicit remote or local failures', async () => {
    let pairedQueried = false
    const local = createFakeClient({
      'bots.groups.list': async () => rpcSuccess({ groups: [] }, 'rt-local'),
      'status.get': async () => rpcSuccess({ runtimeId: 'rt-local', machineName: 'Desk' })
    })
    const localOnly = await listBotGroups(
      { flags: new Map([['environment', 'local']]), client: local.client },
      {
        listPairedEnvironments: async () => {
          pairedQueried = true
          return [{ id: 'env-win', name: 'BuildWin' }]
        },
        createClient: () => {
          pairedQueried = true
          throw new Error('must not dial paired server')
        }
      }
    )
    expect(pairedQueried).toBe(false)
    expect(localOnly.result.hosts).toEqual([
      { kind: 'local', machineName: 'Desk', runtimeId: 'rt-local', status: 'ok', groupCount: 0 }
    ])

    const explicitRemote = createFakeClient(
      {
        'bots.groups.list': async () => {
          throw new RuntimeClientError('runtime_unavailable', 'Remote offline')
        }
      },
      { isRemote: true, environmentSelector: 'BuildWin' }
    )
    await expect(
      listBotGroups({
        flags: new Map([['environment', 'BuildWin']]),
        client: explicitRemote.client
      })
    ).rejects.toMatchObject({ code: 'runtime_unavailable' })

    const brokenLocal = createFakeClient({
      'bots.groups.list': async () => {
        throw new RuntimeClientError('runtime_unavailable', 'Local down')
      }
    })
    await expect(
      listBotGroups(
        { flags: new Map(), client: brokenLocal.client },
        {
          listPairedEnvironments: async () => [],
          createClient: () => explicitRemote.client
        }
      )
    ).rejects.toMatchObject({ code: 'runtime_unavailable' })
  })
})
