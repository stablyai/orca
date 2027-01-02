import { expect, it, onTestFinished, vi } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import {
  AgentModelCatalogStore,
  type AgentModelCatalogProbe,
  type AgentModelCatalogSuccess
} from './agent-model-catalog-store'

const HOME = { variable: 'HOME', path: '/account' }

const success = (id: string): AgentModelCatalogSuccess => ({
  origin: 'probe',
  complete: true,
  models: [{ id, label: id, isDefault: true, efforts: [] }],
  configured: {}
})

function createFixture(options: {
  stamps: Map<string, string>
  models: Map<string, string>
  gate?: Promise<void>
  records?: readonly AgentSessionRecord[]
  sessionFolders?: Map<string, string>
}) {
  let probes = 0
  const resolve = vi.fn<NonNullable<AgentModelCatalogProbe['resolve']>>(async (_home, cwd) => ({
    identity: { command: 'opencode2', cwd },
    inputStamp: options.stamps.get(cwd),
    run: async () => {
      probes += 1
      await options.gate
      return success(options.models.get(cwd)!)
    }
  }))
  const probe: AgentModelCatalogProbe = Object.assign(async () => success('model-a'), { resolve })
  const store = new AgentModelCatalogStore({ now: () => 1000 })
  const records = new Map((options.records ?? []).map((record) => [record.sessionId, record]))
  const service = createAgentModelCatalogService({
    store,
    listsInChatFolder: new Set(['opencode2']),
    contentStampedInChatFolder: new Set(['opencode2']),
    getConversation: (id) => {
      const record = records.get(id)
      return record ? agentSessionConversationView(record) : undefined
    },
    getRecord: (id) => records.get(id),
    drivesRecord: () => true,
    resolveAccountHome: async () => HOME,
    ...(options.sessionFolders
      ? {
          recordWorkspacePath: async (record) =>
            options.sessionFolders?.get(record.sessionId) ?? null
        }
      : {}),
    workspaceMayOverrideDefaultModel: async () => false,
    probes: { opencode2: probe }
  })
  onTestFinished(() => service.stop())
  return { service, store, resolve, probes: () => probes }
}

const session = (sessionId: string, workspaceId: string): AgentSessionRecord =>
  agentSessionRecordFixture({
    sessionId,
    provider: 'opencode2',
    accountHome: HOME,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId,
      workspaceKind: 'folder'
    }
  })

const ids = (result: Awaited<ReturnType<ReturnType<typeof createFixture>['service']['read']>>) =>
  result.origin === 'unknown' ? null : result.models.map((model) => model.id)

it('shares one catalog across workspace paths when content-stamped inputs match', async () => {
  const stamps = new Map([
    ['/project-a', 'stamp-1'],
    ['/project-b', 'stamp-1']
  ])
  const models = new Map([
    ['/project-a', 'model-a'],
    ['/project-b', 'model-b']
  ])
  const fixture = createFixture({ stamps, models })
  const read = (workspacePath: string) =>
    fixture.service.read({ agent: 'opencode2', workspacePath, waitForListing: true })

  expect(ids(await read('/project-a'))).toEqual(['model-a'])
  expect(fixture.probes()).toBe(1)

  expect(ids(await read('/project-b'))).toEqual(['model-a'])
  expect(fixture.probes()).toBe(1)

  expect(ids(await read('/project-a'))).toEqual(['model-a'])
  expect(fixture.probes()).toBe(1)

  stamps.set('/project-b', 'stamp-2')
  expect(ids(await read('/project-b'))).toEqual(['model-b'])
  expect(fixture.probes()).toBe(2)
})

it('isolates different content stamps across workspaces and alternating reads', async () => {
  const stamps = new Map([
    ['/project-a', 'stamp-1'],
    ['/project-b', 'stamp-2']
  ])
  const models = new Map([
    ['/project-a', 'model-a'],
    ['/project-b', 'model-b']
  ])
  const fixture = createFixture({ stamps, models })
  const read = (workspacePath: string) =>
    fixture.service.read({ agent: 'opencode2', workspacePath, waitForListing: true })

  expect(ids(await read('/project-a'))).toEqual(['model-a'])
  expect(fixture.probes()).toBe(1)

  expect(ids(await read('/project-b'))).toEqual(['model-b'])
  expect(fixture.probes()).toBe(2)

  expect(ids(await read('/project-a'))).toEqual(['model-a'])
  expect(fixture.probes()).toBe(2)

  expect(ids(await read('/project-b'))).toEqual(['model-b'])
  expect(fixture.probes()).toBe(2)

  expect(ids(await read('/project-a'))).toEqual(['model-a'])
  expect(ids(await read('/project-b'))).toEqual(['model-b'])
  expect(fixture.probes()).toBe(2)
})

it('gives concurrent reads of different content stamps their own probes and rows', async () => {
  const release = Promise.withResolvers<void>()
  const fixture = createFixture({
    stamps: new Map([
      ['/project-a', 'stamp-1'],
      ['/project-b', 'stamp-2']
    ]),
    models: new Map([
      ['/project-a', 'model-a'],
      ['/project-b', 'model-b']
    ]),
    gate: release.promise
  })
  const read = (workspacePath: string) =>
    fixture.service.read({ agent: 'opencode2', workspacePath, waitForListing: true })

  const first = read('/project-a')
  const second = read('/project-b')
  await vi.waitFor(() => expect(fixture.probes()).toBe(2), { timeout: 1_500 }).catch(() => {})
  release.resolve()
  const [a, b] = await Promise.all([first, second])

  expect(fixture.probes()).toBe(2)
  expect(ids(a)).toEqual(['model-a'])
  expect(ids(b)).toEqual(['model-b'])
})

it('shares one probe and listing when concurrent workspaces have the same stamp', async () => {
  const release = Promise.withResolvers<void>()
  const fixture = createFixture({
    stamps: new Map([
      ['/project-a', 'stamp-1'],
      ['/project-b', 'stamp-1']
    ]),
    models: new Map([
      ['/project-a', 'model-a'],
      ['/project-b', 'model-b']
    ]),
    gate: release.promise
  })
  const read = (workspacePath: string) =>
    fixture.service.read({ agent: 'opencode2', workspacePath, waitForListing: true })

  const first = read('/project-a')
  const second = read('/project-b')
  await vi.waitFor(() => expect(fixture.probes()).toBe(1), { timeout: 1_500 }).catch(() => {})
  release.resolve()
  const [a, b] = await Promise.all([first, second])

  expect(fixture.probes()).toBe(1)
  expect(ids(a)).toEqual(ids(b))
  expect(ids(a)).not.toBeNull()
})

it('keys live listings by content stamp so another workspace cannot satisfy it', async () => {
  const stamps = new Map([
    ['/project-a', 'stamp-1'],
    ['/project-b', 'stamp-2']
  ])
  const models = new Map([
    ['/project-a', 'model-a'],
    ['/project-b', 'model-b']
  ])
  const fixture = createFixture({
    stamps,
    models,
    records: [session('a', 'ws-a'), session('b', 'ws-b')],
    sessionFolders: new Map([
      ['a', '/project-a'],
      ['b', '/project-b']
    ])
  })
  const read = (sessionId: string) =>
    fixture.service.read({
      agent: 'opencode2',
      sessionId,
      inSessionWorkspace: true,
      waitForListing: true
    })

  expect(ids(await read('a'))).toEqual(['model-a'])
  expect(fixture.probes()).toBe(1)
  const entryA = fixture.service.peek('a')
  expect(entryA?.models.map((model) => model.id)).toEqual(['model-a'])

  const saved = vi.spyOn(fixture.store, 'recordSuccess')
  fixture.service.recordLiveListing('b', {
    models: [{ id: 'model-b-live', label: 'model-b-live', isDefault: true, efforts: [] }]
  })
  await vi.waitFor(() => expect(saved).toHaveBeenCalled(), { timeout: 1_500 })
  const liveFingerprint = saved.mock.calls[0]?.[0]
  expect(liveFingerprint).not.toBe(entryA?.fingerprint)
  expect(fixture.service.peek('a')?.models.map((model) => model.id)).toEqual(['model-a'])

  expect(ids(await read('a'))).toEqual(['model-a'])
  expect(ids(await read('b'))).toEqual(['model-b-live'])
  expect(fixture.service.peek('b')?.fingerprint).toBe(liveFingerprint)
})
