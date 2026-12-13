import { beforeEach, expect, it, vi } from 'vitest'
import { remoteCliBatch } from './agent-cli-update-batch'
const { call, generation } = vi.hoisted(() => ({ call: vi.fn(), generation: vi.fn() }))
vi.mock('../runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callPairedRuntimeEnvironment: call
}))
vi.mock('../runtime-environments/catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => '/tmp'
}))
vi.mock('../runtime-environments/connections/runtime-environment-transport-generation', () => ({
  getRuntimeEnvironmentTransportGeneration: generation
}))
vi.mock('../runtime-environments/connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: (id: string) => ({
    status: {
      capabilities:
        id === 'legacy'
          ? ['agent-cli-update.v1']
          : ['agent-cli-update.v1', 'agent-cli-auto-update.v1']
    }
  })
}))
const host = (id: string) => ({
  environmentId: id,
  runtimeId: id,
  pairingRevision: 1,
  connectionGeneration: 1
})
const plan = { agent: 'claude', targetVersion: '2.0.0' }
beforeEach(() => {
  call.mockReset()
  generation.mockReturnValue(1)
})
it('bounds discovery and remote installations separately and deduplicates aliases', async () => {
  const active = [0, 0],
    max = [0, 0]
  call.mockImplementation(async (_path, _id, method, params) => {
    const slot = method === 'agentCliUpdate.autoPlan' ? 0 : 1
    max[slot] = Math.max(max[slot], ++active[slot])
    await Promise.resolve()
    active[slot]--
    return { ok: true, result: slot === 0 ? plan : { ...params, outcome: 'succeeded' } }
  })
  const hosts = Array.from({ length: 120 }, (_, i) => host(String(i)))
  const rows = await remoteCliBatch([...hosts, { ...hosts[0], environmentId: 'alias' }], () => true)
  expect(max).toEqual([4, 2])
  expect(rows.map((r) => r.environmentId)).toEqual(hosts.map((h) => h.environmentId))
  expect(rows.every((r) => r.outcome === 'succeeded')).toBe(true)
  expect(call.mock.calls.every((c) => c[7].background && !c[7].wake && c[7].liveOnly())).toBe(true)
})
it('uses a grouped offer without attempting a legacy installation', async () => {
  const models = [{ id: 'm', name: 'Model', minVersion: '2' }]
  const updates = [
    {
      agent: 'claude',
      installedVersion: '1',
      latestVersion: '2',
      command: 'update',
      runnable: true,
      models
    }
  ]
  call.mockResolvedValue({ ok: true, result: { updates } })
  expect(await remoteCliBatch([host('legacy')], () => true)).toMatchObject([
    { outcome: 'reminder', offers: { updates } }
  ])
  expect(call.mock.calls.map((c) => c[2])).toEqual(['agentCliUpdate.check'])
})
it('preserves current and channel lag details from older hosts', async () => {
  const offers = {
    updates: [],
    current: ['claude'],
    channelLags: [
      {
        agent: 'claude',
        installedVersion: '1',
        channelLatestVersion: '1',
        models: [{ id: 'm', name: 'Model', minVersion: '2' }],
        switchCommand: 'switch'
      }
    ]
  }
  call.mockResolvedValue({ ok: true, result: offers })
  expect((await remoteCliBatch([host('legacy')], () => true))[0].offers).toEqual(offers)
})
it('plans independently of disabled reminders and clears a prior failed run', async () => {
  call.mockImplementation(async (_path, _id, method, params) => ({
    ok: true,
    result:
      method === 'agentCliUpdate.check'
        ? { updates: [] }
        : method === 'agentCliUpdate.autoPlan'
          ? plan
          : { ...params, outcome: 'succeeded' }
  }))
  const [row] = await remoteCliBatch([host('off')], () => true)
  expect(call.mock.calls.map((c) => c[2])).toEqual([
    'agentCliUpdate.autoPlan',
    'agentCliUpdate.autoRun'
  ])
  expect(row.offers).toEqual({ updates: [], current: ['claude'] })
})
it('keeps dispatched results when hidden and leaves queued hosts due', async () => {
  let visible = true
  const checked = vi.fn()
  call.mockImplementation(
    async (_path, id, method, params, _timeout, _revision, _envelope, options) => {
      options.onDispatched()
      if (method === 'agentCliUpdate.autoPlan') {
        if (id === 'd') {
          visible = false
        }
        return { ok: true, result: null }
      }
      return { ok: true, result: { ...params, outcome: 'succeeded' } }
    }
  )
  const rows = await remoteCliBatch(['a', 'b', 'c', 'd', 'e'].map(host), () => visible, checked)
  expect(checked.mock.calls.flat()).toEqual(['a', 'b', 'c', 'd'])
  expect(rows.map((r) => r.outcome)).toEqual([
    'deferred',
    'deferred',
    'deferred',
    'deferred',
    'skipped'
  ])
})
it('keeps a successful installation if the owner hides after dispatch', async () => {
  let visible = true
  call
    .mockResolvedValueOnce({ ok: true, result: plan })
    .mockImplementationOnce(
      async (_path, _id, _method, params, _timeout, _revision, _envelope, options) => {
        options.onDispatched()
        visible = false
        return { ok: true, result: { ...params, outcome: 'succeeded' } }
      }
    )
  expect(await remoteCliBatch([host('a')], () => visible)).toMatchObject([{ outcome: 'succeeded' }])
})
it('withdraws queued work on desktop policy or transport changes', async () => {
  await remoteCliBatch([host('a'), host('b')], () => false)
  expect(call).not.toHaveBeenCalled()
  call.mockImplementation(async () => {
    generation.mockReturnValue(2)
    return { ok: true, result: plan }
  })
  await remoteCliBatch([host('a')], () => true)
  expect(call.mock.calls.map((c) => c[2])).toEqual(['agentCliUpdate.autoPlan'])
})
it('reconciles a lost reply by the same ID without a second install', async () => {
  call
    .mockResolvedValueOnce({ ok: true, result: plan })
    .mockRejectedValueOnce(new Error('timeout'))
    .mockImplementationOnce(async (_path, _id, _method, params) => ({
      ok: true,
      result: { ...params, outcome: 'failed' }
    }))
  const [row] = await remoteCliBatch([host('a')], () => true)
  expect(row.outcome).toBe('failed')
  expect(call.mock.calls[2][2]).toBe('agentCliUpdate.autoResult')
  expect(call.mock.calls[2][3]).toEqual({ requestId: call.mock.calls[1][3].requestId })
})
