import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn() }))

vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch }) }))

describe('readModelsNeedingCliUpdate', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.resetModules()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-11T00:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('falls back to the bundled list on fetch failure, retries after backoff, and caches success hourly', async () => {
    const published = {
      models: [{ agent: 'codex', id: 'gpt-next', name: 'GPT-Next', minVersion: '0.171.0' }]
    }
    fetch
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(published)))

    const { readModelsNeedingCliUpdate } = await import('./agent-cli-model-requirements')

    expect(await readModelsNeedingCliUpdate('codex', '0.170.0', '0.171.0')).toEqual([])
    expect(fetch).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 59_000)
    expect(await readModelsNeedingCliUpdate('codex', '0.170.0', '0.171.0')).toEqual([])
    expect(fetch).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 1_000)
    expect(await readModelsNeedingCliUpdate('codex', '0.170.0', '0.171.0')).toEqual([
      { id: 'gpt-next', name: 'GPT-Next', minVersion: '0.171.0' }
    ])
    expect(fetch).toHaveBeenCalledTimes(2)

    vi.setSystemTime(Date.now() + 59 * 60_000)
    expect(await readModelsNeedingCliUpdate('codex', '0.170.0', '0.171.0')).toEqual([
      { id: 'gpt-next', name: 'GPT-Next', minVersion: '0.171.0' }
    ])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('refreshes on a 5-min on-demand TTL, keeps ordinary reads from consuming change signals, and preserves failure backoff', async () => {
    const first = {
      models: [{ agent: 'codex', id: 'gpt-a', name: 'GPT-A', minVersion: '0.171.0' }]
    }
    const second = {
      models: [{ agent: 'codex', id: 'gpt-b', name: 'GPT-B', minVersion: '0.173.0' }]
    }
    fetch
      .mockResolvedValueOnce(new Response(JSON.stringify(first)))
      .mockResolvedValueOnce(new Response(JSON.stringify(first)))
      .mockResolvedValueOnce(new Response(JSON.stringify(second)))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(second)))
    const { readModelsNeedingCliUpdate, refreshModelRequirementsOnDemand } =
      await import('./agent-cli-model-requirements')
    await readModelsNeedingCliUpdate('codex', '0.170.0', '0.171.0')
    vi.setSystemTime(Date.now() + 4 * 60_000)
    // Ordinary read fetched `first` without invalidating release caches; first on-demand refresh sees changed: true.
    expect(await refreshModelRequirementsOnDemand()).toEqual({ list: first, changed: true })
    expect(fetch).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 60_000)
    expect(await refreshModelRequirementsOnDemand()).toEqual({ list: first, changed: false })
    expect(fetch).toHaveBeenCalledTimes(2)
    // An ordinary hourly refresh that picks up `second` still leaves changed: true for the next on-demand refresh.
    vi.setSystemTime(Date.now() + 60 * 60_000)
    await readModelsNeedingCliUpdate('codex', '0.170.0', '0.173.0')
    expect(await refreshModelRequirementsOnDemand()).toEqual({ list: second, changed: true })
    expect(fetch).toHaveBeenCalledTimes(3)
    // Failure preserves last good list and respects exponential backoff (1m, then 2m).
    for (const [stepMs, calls] of [
      [5 * 60_000, 4],
      [59_000, 4],
      [1_000, 5],
      [119_000, 5],
      [1_000, 6]
    ] as const) {
      vi.setSystemTime(Date.now() + stepMs)
      expect(await refreshModelRequirementsOnDemand()).toEqual({ list: second, changed: false })
      expect(fetch).toHaveBeenCalledTimes(calls)
    }
  })

  it('splits models into reachable updates vs. channel-lagged models', async () => {
    const { splitModelsNeedingCliUpdate } = await import('./agent-cli-model-requirements')
    const list = {
      models: [
        { agent: 'claude', id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' },
        { agent: 'claude', id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', minVersion: '2.1.275' },
        { agent: 'claude', id: 'claude-haiku-5-5', name: 'Haiku 5.5', minVersion: '2.1.270' }
      ]
    }
    expect(splitModelsNeedingCliUpdate(list, 'claude', '2.1.270', '2.1.275')).toEqual({
      reachable: [{ id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', minVersion: '2.1.275' }],
      channelLagged: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' }]
    })
  })
})
