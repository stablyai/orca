import { expect, it } from 'vitest'
import {
  createRetryBudget,
  GitHubApiError,
  updatePullRequest
} from '../../../../.github/scripts/pr-test-loc-summary.mjs'
import { mergeLocBlock, sumChangedFiles } from '../../../../.github/scripts/pr-test-loc-table.mjs'

const repoArgs = { owner: 'o', repo: 'r', pullNumber: 7, token: 't' }
const totals = sumChangedFiles([{ filename: 'src/a.ts', additions: 3, deletions: 1 }])

function reply({ status = 200, headers = {}, body }) {
  return new Response(JSON.stringify(body ?? {}), {
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers
  })
}

function scripted(replies) {
  const calls = []
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ method: init?.method ?? 'GET', body: init?.body, signal: init?.signal })
      const next = replies.shift()
      return typeof next === 'function' ? next(init) : reply(next)
    }
  }
}

const FAKE_START_MS = 1_000_000

function fakeClockBudget(windowMs, { oversleepMs = 0, ...options } = {}) {
  let now = FAKE_START_MS
  const sleeps = []
  const budget = createRetryBudget({
    windowMs,
    ...options,
    nowImpl: () => now,
    wallNowImpl: () => now,
    sleepImpl: async (ms) => {
      sleeps.push(ms)
      now += ms + oversleepMs
    }
  })
  return {
    budget,
    sleeps,
    advance: (ms) => {
      now += ms
    }
  }
}

// Settles only when the request's own abort signal fires; a missing signal fails fast instead of hanging.
function hangUntilAborted(init) {
  return new Promise((_resolve, reject) => {
    if (init?.signal == null) {
      reject(new Error('retry request had no abort signal'))
      return
    }
    const safety = setTimeout(() => reject(new Error('retry was not aborted in time')), 2_000)
    init.signal.addEventListener('abort', () => {
      clearTimeout(safety)
      reject(init.signal.reason)
    })
  })
}

it('merges into the body as it is after a server error instead of replaying the old one', async () => {
  const edited = scripted([
    { body: { body: 'original' } },
    { status: 502 },
    { body: { body: 'edited meanwhile' } },
    {}
  ])
  const { budget } = fakeClockBudget(60_000)
  await expect(
    updatePullRequest({ ...repoArgs, totals, budget, fetchImpl: edited.fetchImpl })
  ).resolves.toBe('updated')
  expect(edited.calls.map((call) => call.method)).toEqual(['GET', 'PATCH', 'GET', 'PATCH'])
  expect(JSON.parse(edited.calls[3].body).body).toContain('edited meanwhile')
  // The recovery read spends the shared window like any retry.
  expect(edited.calls[2].signal).toBeDefined()

  // A write the server error hid already landed: the read-back confirms it, and nothing is sent again.
  const landed = scripted([
    { body: { body: '' } },
    { status: 502 },
    { body: { body: mergeLocBlock('', totals) } }
  ])
  await expect(
    updatePullRequest({
      ...repoArgs,
      totals,
      budget: fakeClockBudget(60_000).budget,
      fetchImpl: landed.fetchImpl
    })
  ).resolves.toBe('updated')
  expect(landed.calls.map((call) => call.method)).toEqual(['GET', 'PATCH', 'GET'])
})

it('keeps recovery inside the shared deadline, including body consumption', async () => {
  const slowRead = scripted([{ body: { body: '' } }, { status: 502 }, hangUntilAborted])
  await expect(
    updatePullRequest({
      ...repoArgs,
      totals,
      budget: fakeClockBudget(1_100, { attemptReserveMs: 50 }).budget,
      fetchImpl: slowRead.fetchImpl
    })
  ).rejects.toMatchObject({ writeUncertain: true, rateLimited: false })
  expect(slowRead.calls.map((call) => call.method)).toEqual(['GET', 'PATCH', 'GET'])
  expect(slowRead.calls[2].signal?.aborted).toBe(true)

  const { budget, advance } = fakeClockBudget(60_000)
  const expiredBody = scripted([
    { body: { body: '' } },
    { status: 502 },
    () => ({
      ok: true,
      json: async () => {
        advance(60_000)
        return { body: 'edited meanwhile' }
      }
    })
  ])
  await expect(
    updatePullRequest({ ...repoArgs, totals, budget, fetchImpl: expiredBody.fetchImpl })
  ).rejects.toMatchObject({ writeUncertain: true, rateLimited: false })
  expect(expiredBody.calls.map((call) => call.method)).toEqual(['GET', 'PATCH', 'GET'])
})

it('keeps a write uncertain after a server error, whatever a later attempt says', async () => {
  for (const [later, budgetOptions] of [
    [{ status: 429, headers: { 'retry-after': '1' } }, {}],
    [{ status: 403, headers: { 'x-ratelimit-remaining': '0' } }, {}],
    [
      {
        status: 403,
        headers: { 'x-ratelimit-remaining': '812' },
        body: { message: 'Resource not accessible by integration' }
      },
      {}
    ],
    [hangUntilAborted, { windowMs: 1_100, attemptReserveMs: 50 }]
  ]) {
    const { budget } = fakeClockBudget(budgetOptions.windowMs ?? 60_000, budgetOptions)
    const { fetchImpl, calls } = scripted([
      { body: { body: '' } },
      { status: 502 },
      { body: { body: '' } },
      later
    ])
    const error = await updatePullRequest({ ...repoArgs, totals, budget, fetchImpl }).catch(
      (caught) => caught
    )
    expect(error).toBeInstanceOf(GitHubApiError)
    expect(error).toMatchObject({ writeUncertain: true, rateLimited: false })
    expect(error.message).toContain('write outcome uncertain')
    if (later === hangUntilAborted) {
      expect(calls.at(-1).signal?.aborted).toBe(true)
    }
  }

  const { budget } = fakeClockBudget(60_000)
  const recovered = scripted([{ body: { body: '' } }, { status: 502 }, { body: { body: '' } }, {}])
  await expect(
    updatePullRequest({ ...repoArgs, totals, budget, fetchImpl: recovered.fetchImpl })
  ).resolves.toBe('updated')
})

it('keeps a first PATCH transport failure uncertain and reads again before another write', async () => {
  const failed = scripted([
    { body: { body: 'original' } },
    () => {
      throw new Error('private transport detail')
    }
  ])
  await expect(
    updatePullRequest({
      ...repoArgs,
      totals,
      budget: fakeClockBudget(0).budget,
      fetchImpl: failed.fetchImpl
    })
  ).rejects.toMatchObject({ writeUncertain: true, rateLimited: false })

  const recovery = scripted([
    { body: { body: 'original' } },
    () => {
      throw new Error('connection lost')
    },
    { body: { body: 'edited meanwhile' } },
    {}
  ])
  await expect(
    updatePullRequest({
      ...repoArgs,
      totals,
      budget: fakeClockBudget(60_000).budget,
      fetchImpl: recovery.fetchImpl
    })
  ).resolves.toBe('updated')
  expect(recovery.calls.map((call) => call.method)).toEqual(['GET', 'PATCH', 'GET', 'PATCH'])
  expect(JSON.parse(recovery.calls[3].body).body).toContain('edited meanwhile')
})
