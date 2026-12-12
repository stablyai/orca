import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalAutomationManager } from '../../../shared/automations/external/external-automation'
import type { ScopedExternalManagerListRequest } from '../../../shared/automations/external/external-automation-scope'
import { ExternalAutomationManagerCache } from './external-automation-manager-cache'
import { ExternalAutomationProbeScheduler } from './external-automation-probe-scheduler'
import { listLocalManager } from './external-manager-discovery'
import { createScopedExternalAutomations } from './scoped-external-automations'

vi.mock('./external-manager-discovery', () => ({ listLocalManager: vi.fn() }))
vi.mock('./external-manager-mutations', () => ({
  runExternalAutomationAction: vi.fn(async () => undefined)
}))

const request: ScopedExternalManagerListRequest = {
  owner: { authority: { kind: 'desktop' }, selector: { kind: 'self' } },
  provider: 'openclaw'
}

function manager(label: string): ExternalAutomationManager {
  return {
    id: 'openclaw:local',
    provider: 'openclaw',
    label,
    targetLabel: 'This computer',
    target: { type: 'local' },
    status: 'available',
    error: null,
    canManage: true,
    jobs: []
  }
}

describe('scoped external automations', () => {
  beforeEach(() => {
    vi.mocked(listLocalManager).mockReset()
  })

  it('does not reuse or cache a probe that began before an action', async () => {
    let releaseStaleRead!: (value: ExternalAutomationManager) => void
    vi.mocked(listLocalManager)
      .mockImplementationOnce(() => new Promise((resolve) => (releaseStaleRead = resolve)))
      .mockResolvedValue(manager('after action'))
    const automations = createScopedExternalAutomations({
      registry: { getSshTargets: () => [] },
      scheduler: new ExternalAutomationProbeScheduler(),
      cache: new ExternalAutomationManagerCache()
    })

    const readBeforeAction = automations.listManager(request)
    await automations.runAction({ ...request, jobId: 'job-1', action: 'pause' })
    const readAfterAction = automations.listManager(request)
    releaseStaleRead(manager('before action'))
    await readBeforeAction

    expect((await readAfterAction).manager?.label).toBe('after action')
    expect((await automations.listManager(request)).manager?.label).toBe('after action')
  })

  it('lets reads after a refresh join the refresh probe, never an older one that ends later', async () => {
    let releaseOlderProbe!: (value: ExternalAutomationManager) => void
    vi.mocked(listLocalManager)
      .mockImplementationOnce(() => new Promise((resolve) => (releaseOlderProbe = resolve)))
      .mockResolvedValue(manager('after retry'))
    const automations = createScopedExternalAutomations({
      registry: { getSshTargets: () => [] },
      scheduler: new ExternalAutomationProbeScheduler(),
      cache: new ExternalAutomationManagerCache()
    })

    const olderRead = automations.listManager(request)
    const retry = automations.listManager({ ...request, refresh: true })
    const readDuringRetry = automations.listManager(request)
    expect((await retry).manager?.label).toBe('after retry')
    expect((await readDuringRetry).manager?.label).toBe('after retry')
    releaseOlderProbe(manager('before retry'))
    await olderRead

    expect((await automations.listManager(request)).manager?.label).toBe('after retry')
    expect(listLocalManager).toHaveBeenCalledTimes(2)
  })

  it('keeps the newest refresh when an earlier overlapping refresh ends later', async () => {
    let releaseFirstRefresh!: (value: ExternalAutomationManager) => void
    vi.mocked(listLocalManager)
      .mockImplementationOnce(() => new Promise((resolve) => (releaseFirstRefresh = resolve)))
      .mockResolvedValue(manager('second refresh'))
    const automations = createScopedExternalAutomations({
      registry: { getSshTargets: () => [] },
      scheduler: new ExternalAutomationProbeScheduler(),
      cache: new ExternalAutomationManagerCache()
    })

    const firstRefresh = automations.listManager({ ...request, refresh: true })
    const secondRefresh = automations.listManager({ ...request, refresh: true })
    expect((await secondRefresh).manager?.label).toBe('second refresh')
    releaseFirstRefresh(manager('first refresh'))
    await firstRefresh

    expect((await automations.listManager(request)).manager?.label).toBe('second refresh')
  })

  it('keeps a refresh epoch only while a probe for that host can still finish', async () => {
    let releaseProbe!: (value: ExternalAutomationManager) => void
    vi.mocked(listLocalManager)
      .mockImplementationOnce(() => new Promise((resolve) => (releaseProbe = resolve)))
      .mockResolvedValue(manager('after retry'))
    const cache = new ExternalAutomationManagerCache()
    const automations = createScopedExternalAutomations({
      registry: { getSshTargets: () => [] },
      scheduler: new ExternalAutomationProbeScheduler(),
      cache
    })

    const olderRead = automations.listManager(request)
    const retry = automations.listManager({ ...request, refresh: true })
    expect((await retry).manager?.label).toBe('after retry')
    // The older probe is still out, so its stale answer must stay fenced off.
    expect(cache.trackedRefreshEpochs).toBe(1)
    releaseProbe(manager('before retry'))
    await olderRead
    expect(cache.trackedRefreshEpochs).toBe(0)
    expect((await automations.listManager(request)).manager?.label).toBe('after retry')
  })
})
