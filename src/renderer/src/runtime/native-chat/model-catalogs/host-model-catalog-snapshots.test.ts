import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../requests/structured-agent-session-call', () => ({ callStructuredAgentSession: rpc }))

import {
  forgetHostModelCatalogSnapshots,
  hostModelCatalogGeneration,
  preloadHostModelCatalogSnapshots,
  readHostModelCatalogSnapshot,
  resetHostModelCatalogSnapshotsForTests
} from './host-model-catalog-snapshots'

const LOCAL = { kind: 'local' } as const
const LAUNCH = { newLaunch: true, seedsModel: true }
const catalog = (id: string): AgentSessionModelCatalogResult => ({
  origin: 'probe',
  fetchedAt: 1,
  models: [{ id, label: id, isDefault: true, efforts: [] }]
})

beforeEach(() => {
  resetHostModelCatalogSnapshotsForTests()
  rpc.mockReset()
})

it('selective forget invalidates only named agents without discarding sibling preloads or generations', async () => {
  const [codex, agy] = [0, 1].map(() => Promise.withResolvers<AgentSessionModelCatalogResult>())
  rpc.mockImplementation((_t, _m, p: { agent: string }) =>
    p.agent === 'codex' ? codex.promise : agy.promise
  )
  const preload = preloadHostModelCatalogSnapshots(LOCAL, ['codex', 'antigravity'])
  const [codexGen0, agyGen0] = ['codex', 'antigravity'].map((a) =>
    hostModelCatalogGeneration(LOCAL, a)
  )
  forgetHostModelCatalogSnapshots(LOCAL, ['antigravity'])
  expect([
    hostModelCatalogGeneration(LOCAL, 'codex'),
    hostModelCatalogGeneration(LOCAL, 'antigravity') > agyGen0
  ]).toEqual([codexGen0, true])
  codex.resolve(catalog('gpt-6'))
  agy.resolve(catalog('gemini-4'))
  await preload
  expect([
    readHostModelCatalogSnapshot(LOCAL, 'codex', LAUNCH)?.origin,
    readHostModelCatalogSnapshot(LOCAL, 'antigravity', LAUNCH)
  ]).toEqual(['probe', undefined])
  forgetHostModelCatalogSnapshots(LOCAL)
  expect([
    hostModelCatalogGeneration(LOCAL, 'codex') > codexGen0,
    readHostModelCatalogSnapshot(LOCAL, 'codex', LAUNCH)
  ]).toEqual([true, undefined])
})
