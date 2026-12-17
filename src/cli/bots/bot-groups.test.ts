import { describe, expect, it } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import {
  readHostBotGroups,
  type BotGroupsRpcClient,
  type BotGroupsRpcMethodMap
} from './bot-groups'
import { formatBotGroupList } from './bot-groups-format'

function rpcSuccess<T>(result: T, runtimeId = 'rt-local'): RuntimeRpcSuccess<T> {
  return { id: 'req-1', ok: true, result, _meta: { runtimeId } }
}

type FakeHandlers = {
  [M in keyof BotGroupsRpcMethodMap]?: () => Promise<RuntimeRpcSuccess<BotGroupsRpcMethodMap[M]>>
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
      ...rest: unknown[]
    ): Promise<RuntimeRpcSuccess<BotGroupsRpcMethodMap[M]>> {
      calls.push([method, ...rest])
      const handler = handlers[method]
      if (!handler) {
        throw new Error(`Unexpected RPC call: ${method}`)
      }
      return await handler()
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
})
