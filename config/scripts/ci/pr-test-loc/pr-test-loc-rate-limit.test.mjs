import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createRetryBudget,
  GitHubApiError,
  listPullFiles,
  updatePullRequest
} from '../../../../.github/scripts/pr-test-loc-summary.mjs'
import {
  mergeLocBlock,
  renderLocBlock,
  sumChangedFiles
} from '../../../../.github/scripts/pr-test-loc-table.mjs'

const projectDir = resolve(import.meta.dirname, '../../../..')
const locScript = join(projectDir, '.github/scripts/pr-test-loc-summary.mjs')
const repoArgs = { owner: 'o', repo: 'r', pullNumber: 7, token: 't' }
const FAR_RESET = String(Math.floor(Date.now() / 1000) + 3600)
const FILES = [{ filename: 'src/a.ts', additions: 3, deletions: 1 }]
const tempDirs = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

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

function fakeClockBudget(windowMs, options = {}) {
  let now = FAKE_START_MS
  const sleeps = []
  const budget = createRetryBudget({
    windowMs,
    ...options,
    nowImpl: () => now,
    sleepImpl: async (ms) => {
      sleeps.push(ms)
      now += ms
    }
  })
  return { budget, sleeps }
}

// Settles only when the request's own abort signal fires; a missing signal fails fast instead of hanging.
function hangUntilAborted(init) {
  return new Promise((_resolve, reject) => {
    if (init?.signal == null) {
      reject(new Error('retry request had no abort signal'))
      return
    }
    init.signal.addEventListener('abort', () => reject(init.signal.reason))
  })
}

async function listFailure(replyFields) {
  const { fetchImpl } = scripted([replyFields])
  return listPullFiles({ ...repoArgs, fetchImpl, budget: createRetryBudget({ windowMs: 0 }) })
    .then(() => undefined)
    .catch((error) => error)
}

describe('GitHub throttle classification', () => {
  it.each([
    ['a bare 429', { status: 429 }, true],
    [
      '403 with an exhausted primary budget',
      { status: 403, headers: { 'x-ratelimit-remaining': '0' } },
      true
    ],
    ['403 with a numeric retry-after', { status: 403, headers: { 'retry-after': '30' } }, true],
    [
      '403 secondary-limit message',
      { status: 403, body: { message: 'You have exceeded a secondary rate limit.' } },
      true
    ],
    [
      '403 permission denial',
      {
        status: 403,
        headers: { 'x-ratelimit-remaining': '4000' },
        body: { message: 'Resource not accessible by integration' }
      },
      false
    ],
    [
      '403 with only a malformed retry-after',
      { status: 403, headers: { 'retry-after': 'soon' } },
      false
    ]
  ])('%s -> rateLimited=%s', async (_label, replyFields, rateLimited) => {
    const error = await listFailure(replyFields)
    expect(error).toBeInstanceOf(GitHubApiError)
    expect(error.rateLimited).toBe(rateLimited)
  })

  it('ignores invalid, negative and stale hints instead of retrying almost immediately', async () => {
    const { budget, sleeps } = fakeClockBudget(300_000)
    const { fetchImpl } = scripted([
      { status: 429, headers: { 'retry-after': '-5' } },
      { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1' } },
      { body: FILES }
    ])
    await expect(listPullFiles({ ...repoArgs, fetchImpl, budget })).resolves.toEqual(FILES)
    expect(sleeps).toEqual([60_000, 60_000])

    const outOfRange = await listFailure({
      status: 429,
      headers: { 'x-ratelimit-reset': '99999999999999', 'retry-after': 'NaN' },
      body: { message: 'API rate limit exceeded\n::error::forged' }
    })
    expect(outOfRange.rateLimited).toBe(true)
    expect(outOfRange.message).toContain('reset=n/a')
    expect(outOfRange.message).not.toMatch(/\n|::error/)
  })

  it('spends one shared wait budget across file pages and fails fast once a wait no longer fits', async () => {
    const { budget, sleeps } = fakeClockBudget(60_000)
    const next = (page) => ({ link: `<https://api.github.com/next?page=${page}>; rel="next"` })
    const { fetchImpl, calls } = scripted([
      { body: FILES, headers: next(2) },
      { status: 403, headers: { 'retry-after': '40' } },
      { body: FILES, headers: next(3) },
      { status: 403, headers: { 'retry-after': '40' } }
    ])
    const error = await listPullFiles({ ...repoArgs, fetchImpl, budget }).catch((caught) => caught)
    expect(error.rateLimited).toBe(true)
    expect(sleeps).toEqual([40_000])
    expect(calls).toHaveLength(4)
  })

  it('waits for the later of retry-after and the primary reset', async () => {
    const resetIn = (ms) => String((FAKE_START_MS + ms) / 1000)
    for (const [retryAfter, resetMs, expected] of [
      ['5', 30_000, 30_000],
      ['50', 30_000, 50_000]
    ]) {
      const { budget, sleeps } = fakeClockBudget(300_000)
      const { fetchImpl } = scripted([
        {
          status: 403,
          headers: {
            'retry-after': retryAfter,
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': resetIn(resetMs)
          }
        },
        { body: FILES }
      ])
      await listPullFiles({ ...repoArgs, fetchImpl, budget })
      expect(sleeps).toEqual([expected])
    }
  })

  it('keeps a 403 whose error body cannot be read out of the write-denied and throttle paths', async () => {
    const brokenBody = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('connection reset'))
          }
        }),
        { status: 403 }
      )
    const hangingBody = () => new Response(new ReadableStream({}), { status: 403 })
    for (const unreadable of [brokenBody, hangingBody]) {
      const { budget } = fakeClockBudget(60_000, { diagnosticReadMs: 20 })
      const { fetchImpl } = scripted([unreadable])
      const error = await updatePullRequest({
        ...repoArgs,
        totals: sumChangedFiles(FILES),
        budget,
        fetchImpl
      }).catch((caught) => caught)
      expect(error).toBeInstanceOf(GitHubApiError)
      expect(error).toMatchObject({ bodyUnreadable: true, rateLimited: false })
      expect(error.message).toContain('error body unreadable')
    }
  })

  it('aborts a retry request that would outlast the shared window', async () => {
    const { budget } = fakeClockBudget(60, { attemptReserveMs: 10 })
    const { fetchImpl, calls } = scripted([
      { status: 429, headers: { 'retry-after': '0' } },
      hangUntilAborted
    ])
    const started = Date.now()
    const error = await listPullFiles({ ...repoArgs, fetchImpl, budget }).catch((caught) => caught)
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(calls[0].signal).toBeUndefined()
    expect(calls[1].signal?.aborted).toBe(true)
    expect(error).toBeInstanceOf(GitHubApiError)
    expect(error).toMatchObject({ rateLimited: false })
    expect(error.message).toMatch(/shared retry window/)
  })

  it('carries one budget from counting into publication', async () => {
    const shared = fakeClockBudget(60_000)
    await listPullFiles({
      ...repoArgs,
      budget: shared.budget,
      fetchImpl: scripted([{ status: 403, headers: { 'retry-after': '40' } }, { body: FILES }])
        .fetchImpl
    })
    const publication = [
      { status: 403, headers: { 'retry-after': '15' } },
      { body: { body: '' } },
      {}
    ]
    const error = await updatePullRequest({
      ...repoArgs,
      totals: sumChangedFiles(FILES),
      budget: shared.budget,
      fetchImpl: scripted([...publication]).fetchImpl
    }).catch((caught) => caught)
    expect(error.rateLimited).toBe(true)
    expect(shared.sleeps).toEqual([40_000])

    const fresh = fakeClockBudget(60_000)
    await expect(
      updatePullRequest({
        ...repoArgs,
        totals: sumChangedFiles(FILES),
        budget: fresh.budget,
        fetchImpl: scripted([...publication]).fetchImpl
      })
    ).resolves.toBe('updated')
    expect(fresh.sleeps).toEqual([15_000])
  })
})

describe('PR body publication', () => {
  const totals = sumChangedFiles(FILES)

  it('never replays a cached body after a throttled write, and re-reads after a throttled read', async () => {
    const throttledWrite = scripted([
      { body: { body: 'original' } },
      { status: 403, headers: { 'x-ratelimit-remaining': '0', 'retry-after': '1' } }
    ])
    const { budget, sleeps } = fakeClockBudget(60_000)
    const error = await updatePullRequest({
      ...repoArgs,
      totals,
      budget,
      fetchImpl: throttledWrite.fetchImpl
    }).catch((caught) => caught)
    expect(error.rateLimited).toBe(true)
    expect(throttledWrite.calls.map((call) => call.method)).toEqual(['GET', 'PATCH'])
    expect(sleeps).toEqual([])

    const throttledRead = scripted([
      { status: 403, headers: { 'retry-after': '1' } },
      { body: { body: 'edited meanwhile' } },
      {}
    ])
    await expect(
      updatePullRequest({ ...repoArgs, totals, budget, fetchImpl: throttledRead.fetchImpl })
    ).resolves.toBe('updated')
    expect(JSON.parse(throttledRead.calls[2].body).body).toContain('edited meanwhile')
  })

  it('reports current, write-denied and uncertain write outcomes distinctly', async () => {
    const current = scripted([{ body: { body: mergeLocBlock('', totals) } }])
    await expect(
      updatePullRequest({ ...repoArgs, totals, fetchImpl: current.fetchImpl })
    ).resolves.toBe('current')

    const denied = scripted([
      { body: { body: '' } },
      {
        status: 403,
        headers: { 'x-ratelimit-remaining': '812' },
        body: { message: 'Resource not accessible by integration' }
      }
    ])
    await expect(
      updatePullRequest({ ...repoArgs, totals, fetchImpl: denied.fetchImpl })
    ).resolves.toBe('write-denied')

    const deniedRead = scripted([{ status: 403, body: { message: 'Forbidden' } }])
    await expect(
      updatePullRequest({ ...repoArgs, totals, fetchImpl: deniedRead.fetchImpl })
    ).resolves.toBe('write-denied')

    const flaky = scripted([
      { body: { body: '' } },
      { status: 502 },
      { status: 502 },
      { status: 502 }
    ])
    const { budget } = fakeClockBudget(60_000)
    await expect(
      updatePullRequest({ ...repoArgs, totals, budget, fetchImpl: flaky.fetchImpl })
    ).rejects.toThrow(/write outcome uncertain/)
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
      const { fetchImpl } = scripted([{ body: { body: '' } }, { status: 502 }, later])
      const error = await updatePullRequest({ ...repoArgs, totals, budget, fetchImpl }).catch(
        (caught) => caught
      )
      expect(error).toBeInstanceOf(GitHubApiError)
      expect(error).toMatchObject({ writeUncertain: true, rateLimited: false })
      expect(error.message).toContain('write outcome uncertain')
    }

    const { budget } = fakeClockBudget(60_000)
    const recovered = scripted([{ body: { body: '' } }, { status: 502 }, {}])
    await expect(
      updatePullRequest({ ...repoArgs, totals, budget, fetchImpl: recovered.fetchImpl })
    ).resolves.toBe('updated')
  })
})

const STUB_FETCH = `
import { readFileSync, writeFileSync } from 'node:fs'
const path = process.env.LOC_FETCH_SCRIPT
globalThis.fetch = async () => {
  const replies = JSON.parse(readFileSync(path, 'utf8'))
  const next = replies.shift()
  writeFileSync(path, JSON.stringify(replies))
  return new Response(JSON.stringify(next.body ?? {}), { status: next.status ?? 200, headers: next.headers })
}
`

function runCli(args, replies, env = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pr-test-loc-cli-')))
  tempDirs.push(dir)
  writeFileSync(join(dir, 'stub-fetch.mjs'), STUB_FETCH)
  writeFileSync(join(dir, 'replies.json'), JSON.stringify(replies))
  writeFileSync(join(dir, 'summary.md'), '')
  writeFileSync(join(dir, 'body.md'), 'Existing body')
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(join(dir, 'stub-fetch.mjs')).href,
      locScript,
      ...args.map((arg) => arg.replace('$BODY', join(dir, 'body.md')))
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_TOKEN: 't',
        GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
        LOC_FETCH_SCRIPT: join(dir, 'replies.json'),
        ...env
      }
    }
  )
  return { ...result, summary: readFileSync(join(dir, 'summary.md'), 'utf8') }
}

const exhausted = {
  status: 403,
  headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': FAR_RESET },
  body: { message: 'API rate limit exceeded for installation.\n::error::forged' }
}
const workflowEnv = { PR_TEST_LOC_WARN_ON_RATE_LIMIT: '1' }

describe('CLI stdio and exit codes', () => {
  it('keeps stdout machine-readable after a recovered retry', () => {
    const result = runCli(
      ['--from-pr', '7'],
      [{ status: 429, headers: { 'retry-after': '0' } }, { body: FILES }]
    )
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(`${renderLocBlock(sumChangedFiles(FILES))}\n`)
    expect(result.stderr).toContain('retrying in 0s')
  })

  it('fails standalone and --merge-body runs on throttles even with the workflow env set', () => {
    for (const args of [
      ['--from-pr', '7'],
      ['--update-pr', '7', '--merge-body', '$BODY']
    ]) {
      const result = runCli(args, [exhausted], workflowEnv)
      expect(result.status).toBe(1)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain('remaining=0')
    }
  })

  it('soft-skips only workflow publication and says which stage was skipped', () => {
    const counting = runCli(['--update-pr', '7'], [exhausted], workflowEnv)
    expect(counting.status).toBe(0)
    expect(counting.stdout).toMatch(/^::warning title=PR test LoC skipped::Counting was skipped/m)
    expect(counting.stdout).not.toMatch(/^::error/m)
    expect(counting.summary).toContain('Counting was skipped')

    const publication = runCli(
      ['--update-pr', '7'],
      [{ body: FILES }, { body: { body: '' } }, exhausted],
      workflowEnv
    )
    expect(publication.status).toBe(0)
    expect(publication.summary).toContain(renderLocBlock(sumChangedFiles(FILES)))
    expect(publication.summary).toContain('publishing it to the PR body was skipped')
    expect(publication.summary).toContain('may be stale or absent')

    const unflagged = runCli(['--update-pr', '7'], [exhausted])
    expect(unflagged.status).toBe(1)
  })

  it('keeps an uncertain write red in workflow mode even when a later attempt is throttled', () => {
    const result = runCli(
      ['--update-pr', '7'],
      [
        { body: FILES },
        { body: { body: '' } },
        { status: 502 },
        { status: 429, headers: { 'retry-after': '1' } }
      ],
      workflowEnv
    )
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('::warning')
    expect(result.stderr).toContain('write outcome uncertain')
  })

  it('keeps ordinary errors red in workflow mode', () => {
    const result = runCli(
      ['--update-pr', '7'],
      [{ status: 404, body: { message: 'Not Found' } }],
      workflowEnv
    )
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('::warning')
  })
})
