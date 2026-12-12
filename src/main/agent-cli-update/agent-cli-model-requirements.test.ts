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
})
