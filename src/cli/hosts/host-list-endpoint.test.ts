import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeRpcFailureError } from '../runtime/connection/types'
import { ENVIRONMENT_HANDLERS } from './environment'
import { formatHostList, type HostListEntry } from './host-format'
import {
  formatSshTargetEndpoint,
  listRegisteredSshTargetsById
} from './host-selector-alternatives'

const printResultMock = vi.hoisted(() => vi.fn())
const listEnvironmentsMock = vi.hoisted(() => vi.fn(async () => []))

vi.mock('../output/command-result-output', () => ({ printResult: printResultMock }))
vi.mock('../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: listEnvironmentsMock
}))
vi.mock('../runtime/profile/metadata', () => ({
  getDefaultUserDataPath: () => '/tmp/orca-user-data'
}))

function fakeClient(call: (method: string, params?: unknown) => Promise<unknown>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers only use call.
  return { call } as unknown as HandlerContext['client']
}

function handlerContext(
  flags: [string, string | boolean][],
  client: HandlerContext['client'],
  json = true
): HandlerContext {
  return { flags: new Map(flags), client, cwd: '/tmp/repo', json }
}

function ok(result: unknown) {
  return { id: 'req', ok: true, result, _meta: { runtimeId: 'local' } }
}

function methodNotFound(method: string): RuntimeRpcFailureError {
  return new RuntimeRpcFailureError({
    id: 'req_old',
    ok: false,
    error: { code: 'method_not_found', message: `Unknown method: ${method}` },
    _meta: { runtimeId: 'runtime-1' }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('formatSshTargetEndpoint', () => {
  it('joins the owner-registered fields into user@host:port', () => {
    expect(formatSshTargetEndpoint({ host: 'box.example.org', port: 2222, username: 'dev' })).toBe(
      'dev@box.example.org:2222'
    )
  })

  it('omits the user prefix when the target has no username', () => {
    expect(formatSshTargetEndpoint({ host: 'box.example.org', port: 22, username: '' })).toBe(
      'box.example.org:22'
    )
  })
})

describe('listRegisteredSshTargetsById', () => {
  it('indexes the owner inventory by target id', async () => {
    const client = fakeClient(async () =>
      ok({
        targets: [
          { id: 'ssh-1', label: 'box-one', host: '10.0.0.1', port: 22, username: 'dev' }
        ]
      })
    )

    const byId = await listRegisteredSshTargetsById(client)

    expect(byId.get('ssh-1')).toMatchObject({ host: '10.0.0.1', port: 22, username: 'dev' })
  })

  it('degrades to an empty map when the runtime predates the inventory method', async () => {
    const client = fakeClient(async (method) => {
      throw methodNotFound(method)
    })

    await expect(listRegisteredSshTargetsById(client)).resolves.toEqual(new Map())
  })
})

describe('orca host list endpoint column', () => {
  const summaries = [
    { id: 'ssh-1', label: 'box-one', connected: true, connectionStatus: 'connected' },
    { id: 'ssh-2', label: 'box-two', remotePlatform: 'linux' as const }
  ]

  function listClient(editable: unknown) {
    return fakeClient(
      vi.fn(async (method: string) => {
        if (method === 'ssh.listEditableTargets') {
          return editable
        }
        if (method === 'ssh.listTargetSummaries') {
          return ok({ targets: summaries })
        }
        if (method === 'status.get') {
          return ok({ machineName: 'dev-box', hostPlatform: 'linux' })
        }
        throw new Error(`unexpected call ${method}`)
      })
    )
  }

  it('adds the owner endpoint and source to each SSH row', async () => {
    const client = listClient(
      ok({
        targets: [
          {
            id: 'ssh-1',
            label: 'box-one',
            host: '10.0.0.1',
            port: 2222,
            username: 'dev',
            source: 'manual'
          },
          { id: 'ssh-2', label: 'box-two', host: 'box.example.org', port: 22, username: '' }
        ]
      })
    )

    await ENVIRONMENT_HANDLERS['host list'](handlerContext([], client))

    const hosts = printResultMock.mock.calls.at(-1)?.[0].result.hosts as HostListEntry[]
    expect(hosts.find((host) => host.id === 'ssh-1')).toMatchObject({
      endpoint: 'dev@10.0.0.1:2222',
      source: 'manual',
      connected: true
    })
    expect(hosts.find((host) => host.id === 'ssh-2')).toMatchObject({
      endpoint: 'box.example.org:22',
      source: 'manual',
      platform: 'linux'
    })
  })

  it('keeps the summary shape when the runtime predates the inventory method', async () => {
    const client = fakeClient(
      vi.fn(async (method: string) => {
        if (method === 'ssh.listEditableTargets') {
          throw methodNotFound(method)
        }
        if (method === 'ssh.listTargetSummaries') {
          return ok({ targets: summaries })
        }
        if (method === 'status.get') {
          return ok({ machineName: 'dev-box', hostPlatform: 'linux' })
        }
        throw new Error(`unexpected call ${method}`)
      })
    )

    await ENVIRONMENT_HANDLERS['host list'](handlerContext([], client))

    const hosts = printResultMock.mock.calls.at(-1)?.[0].result.hosts as HostListEntry[]
    for (const host of hosts.filter((entry) => entry.kind === 'ssh')) {
      expect(host.endpoint).toBeUndefined()
      expect(host.source).toBeUndefined()
    }
  })
})

describe('formatHostList endpoint rendering', () => {
  it('prints the endpoint and flags a target synced from ~/.ssh/config', () => {
    const hosts: HostListEntry[] = [
      {
        kind: 'ssh',
        name: 'box',
        id: 'ssh-1',
        selector: '--host ssh:ssh-1',
        endpoint: 'dev@box:2222',
        source: 'ssh-config'
      },
      {
        kind: 'ssh',
        name: 'plain',
        id: 'ssh-2',
        selector: '--host ssh:ssh-2',
        endpoint: 'plain:22'
      }
    ]

    const text = formatHostList({ hosts })

    expect(text).toContain('box (dev@box:2222, from ~/.ssh/config)')
    expect(text).toContain('plain (plain:22)')
  })
})
