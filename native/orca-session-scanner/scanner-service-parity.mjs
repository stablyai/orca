import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  additional,
  indexedDetailRows,
  indexedOrder,
  indexedRows,
  writeIdentifierFixture,
  writeFixture,
  seedJournalFixtures,
  seedProviderFixtures,
  seedScopedFixtures,
  scopedProviderScans,
  assertParity,
  normalizeScopedWork
} from './scanner-provider-fixtures.mjs'
import { setTimeout as delay } from 'node:timers/promises'

const [electronArg, rustArg, mode] = process.argv.slice(2)
const controlOnly = mode === '--control-only'
const indexed = process.env.ORCA_SCANNER_INDEXED_FIXTURE === '1'
const bulk = process.env.ORCA_SCANNER_BULK_FIXTURE === '1'
const providers = process.env.ORCA_SCANNER_PROVIDER_FIXTURE === '1'
assert.ok(!(indexed && controlOnly), 'Run the indexed fixture with the full request workload')
assert.ok(
  !(bulk && (controlOnly || (indexed && providers))),
  'Bulk fixture needs the scan workload; drop --control-only or the indexed provider fixture'
)
if (!electronArg) {
  throw new Error(
    'Usage: node scanner-service-parity.mjs ELECTRON_BINARY [RUST_SCANNER_BINARY [--control-only]]'
  )
}

const fixture = await mkdtemp(join(tmpdir(), 'orca-scanner-parity-'))
const sessionId = '4efb7704-0e58-4010-98ba-a208ddc9e77a'
const projects = join(fixture, 'projects')
const parent = join(projects, 'synthetic', `${sessionId}.jsonl`)
const subagent = join(dirname(parent), sessionId, 'subagents', 'agent-fixture.jsonl')
const prompt = 'Scanner parity fixture café'
const timestamp = new Date('2026-01-01T00:00:00.000Z')
const roots = { claudeProjectsDir: projects, wslHomeDirs: [] }
if (providers) {
  for (const [agent, key] of additional) {
    roots[key] = agent === 'antigravity' ? join(fixture, agent, 'brain') : join(fixture, agent)
  }
  roots.opencodeDbPaths = [join(fixture, 'opencode.db')]
  if (indexed) {
    roots.orcaJournalDbPath = join(fixture, 'agent-session-domain.db')
  }
}

async function transcript(path, text, options = {}) {
  const user = {
    type: 'user',
    sessionId: options.id ?? sessionId,
    timestamp: (options.time ?? timestamp).toISOString(),
    cwd: options.cwd ?? join(fixture, 'workspace'),
    message: { role: 'user', content: text }
  }
  const modified = new Date((options.time ?? timestamp).getTime() + (options.time ? 1 : 0))
  await writeFixture(
    path,
    ['{malformed json}', JSON.stringify(user), ...(options.extra ?? []), ''].join('\n'),
    modified
  )
}

const workspace = join(fixture, 'workspace')
const scoped = join(fixture, 'scoped')
const deletedPath = join(projects, 'synthetic', 'phase-deleted.jsonl')
const addedPath = join(projects, 'synthetic', 'phase-added.jsonl')
const newestFixture = new Date('2025-12-30T00:01:00Z')
const olderFixture = new Date('2025-12-30T00:00:00Z')

async function bulkTranscripts() {
  const large = 'Synthetic long assistant response '.repeat(32_768)
  for (let n = 0; n < 500; n += 1) {
    const id = `a37d233d-80e1-4c75-8178-${String(n).padStart(12, '0')}`
    const cwd = n < 30 ? workspace : join(fixture, 'workspaces', String(n % 8))
    const bucket = cwd.replace(/[^a-zA-Z0-9]/g, '-')
    const path = join(projects, bucket, `${id}.jsonl`)
    const time = new Date(timestamp.getTime() - (500 - n) * 1000)
    const assistant = JSON.stringify({
      type: 'assistant',
      timestamp: time.toISOString(),
      gitBranch: 'synthetic-branch',
      message: {
        model: 'synthetic-model',
        content: [
          { type: 'thinking', thinking: 'fixture' },
          { type: 'text', text: n % 17 === 0 ? large : `Answer ${n}` }
        ],
        usage: { input_tokens: n, output_tokens: 3, cache_read_input_tokens: 2 }
      }
    })
    if (n % 101 === 0) {
      await writeFixture(
        path,
        n === 101 ? `{${'x'.repeat(10 * 1024 * 1024)}\n` : 'not JSON\n',
        time
      )
      continue
    }
    const text = [{ type: 'text', text: `Synthetic prompt ${n} 🧪\nsecond line` }]
    const extra = Array.from({ length: (n % 9) + 1 }, () => assistant)
    if (n % 13 === 0) {
      extra.push(JSON.stringify({ type: 'custom-title', customTitle: `Named fixture ${n}` }))
    }
    await transcript(path, text, { id, extra, cwd, time })
    if (n % 83 === 0) {
      await transcript(join(dirname(path), id, 'subagents', 'agent-child.jsonl'), 'Child', {
        id,
        cwd,
        time
      })
    }
  }
}

async function run(binary, native, existingDatabase) {
  const env = {
    HOME: fixture,
    USERPROFILE: fixture,
    XDG_DATA_HOME: join(fixture, 'data'),
    APPDATA: join(fixture, 'app-data'),
    LOCALAPPDATA: join(fixture, 'local-data'),
    ORCA_BACKGROUND_LAUNCH: '1',
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    ...(!native ? { ELECTRON_RUN_AS_NODE: '1' } : {})
  }
  const stdio = ['ignore', 'ignore', 'inherit', 'ipc']
  const child = native
    ? spawn(resolve(binary), [], { env, stdio, windowsHide: true })
    : fork(resolve('out/main/session-scanner-service-entry.js'), [], {
        execPath: resolve(binary),
        execArgv: ['--max-old-space-size=384'],
        env,
        stdio,
        windowsHide: true
      })
  const exit = once(child, 'exit')
  // The active exchange also observes spawn errors.
  void exit.catch(() => {})
  let pending
  const searchStates = []
  child.on('message', (message) => {
    if (message.type === 'sessionSearchRoots') {
      child.send({ type: 'sessionSearchRoots', id: message.id, roots })
    } else if (message.type === 'searchState') {
      searchStates.push(message)
    } else {
      pending?.(message)
    }
  })
  let nextId = 0
  async function exchange(input, done) {
    const messages = []
    const controller = new AbortController()
    try {
      return await Promise.race([
        new Promise((resolveAnswer, reject) => {
          pending = (message) => {
            if (message.type === 'trace') {
              return
            }
            messages.push(message)
            if (done(message)) {
              resolveAnswer(messages)
            }
          }
          child.send(input, (error) => {
            if (error) {
              reject(error)
            }
          })
        }),
        exit.then(([code, signal]) => {
          throw new Error(`Scanner exited: ${code ?? signal}`)
        }),
        delay(15_000, undefined, { signal: controller.signal }).then(() => {
          throw new Error(`Scanner timed out: ${input.operation ?? input.type}`)
        })
      ])
    } finally {
      controller.abort()
      pending = undefined
    }
  }

  async function request(operation, body = {}) {
    const id = ++nextId
    return exchange(
      { type: 'request', id, operation, ...body },
      (message) => message.id === id && ['result', 'error'].includes(message.type)
    )
  }

  try {
    const sessionSearch = indexed
      ? {
          databasePath:
            existingDatabase ?? join(fixture, native ? 'rust-index.db' : 'node-index.db'),
          settings: { enabled: true, historyDays: null },
          roots
        }
      : null
    // Upstream starts indexing immediately and can warm the shared parse cache before a scan.
    // Compare cold scan work exactly, then enable indexing for the search protocol checks.
    const indexAfterScan = indexed && !providers && !existingDatabase
    const [ready] = await exchange(
      {
        type: 'init',
        protocol: 2,
        sessionParseCache: indexed
          ? {
              filePath: join(fixture, native ? 'rust-cache' : 'node-cache', 'parse.json'),
              appVersion: 'synthetic-parity'
            }
          : null,
        sessionSearch: indexAfterScan ? null : sessionSearch
      },
      (message) => message.type === 'ready'
    )
    assert.deepEqual(ready, { type: 'ready', protocol: 2, pid: child.pid })
    const answers = {}
    if (existingDatabase) {
      await request('searchReconcile')
      const answer = (await request('searchSessions', { request: { query: 'phaseword' } })).at(-1)
      assert.equal(answer.type, 'result')
      delete answer.value.durationMs
      return answer.value
    }
    if (!controlOnly && !(indexed && providers)) {
      async function scan(options) {
        const messages = await request('scan', { options })
        const result = messages.at(-1)
        assert.equal(result.type, 'result', result.message)
        assert.ok(result.value.durationMs >= 0)
        assert.ok(Number.isFinite(Date.parse(result.value.result.scannedAt)))
        delete result.value.durationMs
        delete result.value.result.scannedAt
        assert.deepEqual(result.value.result.sessions, [])
        assert.ok(messages.some((message) => message.type === 'progress'))
        if (options.scopePaths?.length) {
          normalizeScopedWork(result.value.work)
        }
        return messages.filter(
          (message) => message.type !== 'progress' && message.type !== 'partialSessions'
        )
      }
      answers.scan = await scan(roots)
      if (providers) {
        Object.assign(answers, await scopedProviderScans(scan, { ...roots, scopePaths: [scoped] }))
      }
      if (bulk) {
        answers.scoped = await scan({ ...roots, limit: 12, scopePaths: [workspace] })
        answers.scopeOnly = await scan({
          ...roots,
          limit: 12,
          scopePaths: [workspace],
          scopeOnly: true
        })
        const named = answers.scan
          .flatMap((page) => page.sessions ?? [])
          .find((session) => session.titleKind === 'named')
        assert.ok(named)
        answers.namedTitleById = await request('titles', {
          requests: [{ agent: 'claude', sessionId: named.sessionId }]
        })
        assert.equal(answers.namedTitleById.at(-1).value.titles[0]?.title, named.title)
        answers.firstBlockPrompt = await request('firstPrompt', {
          request: { agent: 'claude', filePath: named.filePath }
        })
        assert.match(
          answers.firstBlockPrompt.at(-1).value.prompt,
          /^Synthetic prompt \d+ 🧪\nsecond line$/
        )
        const cancelId = ++nextId
        let sentCancel = false
        const cancelled = await exchange(
          {
            type: 'request',
            id: cancelId,
            operation: 'scan',
            options: { ...roots, unlimited: true }
          },
          (message) => {
            if (!sentCancel && message.id === cancelId && message.type === 'progress') {
              sentCancel = true
              child.send({ type: 'cancel', id: cancelId })
            }
            return message.id === cancelId && ['result', 'error'].includes(message.type)
          }
        )
        assert.ok(
          ['This operation was aborted', 'Agent Session History scan was cancelled'].includes(
            cancelled.at(-1).message
          )
        )
        answers.cancelled = { ...cancelled.at(-1), message: 'cancelled' }
      }
      answers.titles = await request('titles', {
        requests: [{ agent: 'claude', sessionId, transcriptPath: parent }]
      })
      answers.subagents = await request('subagents', {
        request: { agent: 'claude', parentFilePath: parent }
      })
      answers.firstPrompt = await request('firstPrompt', {
        request: { agent: 'claude', filePath: parent }
      })
      if (providers) {
        for (const [agent, key, relative] of additional) {
          const filePath = join(roots[key], relative)
          answers[`${agent}Title`] = await request('titles', {
            requests: [{ agent, sessionId: `${agent}-fixture`, transcriptPath: filePath }]
          })
          answers[`${agent}Prompt`] = await request('firstPrompt', { request: { agent, filePath } })
          assert.equal(answers[`${agent}Prompt`].at(-1).value?.prompt, `Prompt for ${agent}`)
          if (agent === 'omp') {
            answers.ompChildren = await request('subagents', {
              request: { agent, parentFilePath: filePath }
            })
            assert.equal(answers.ompChildren.at(-1).value?.sessions.length, 1)
          }
        }
        answers.opencode2Prompt = await request('firstPrompt', {
          request: {
            agent: 'opencode2',
            filePath: roots.opencodeDbPaths[0],
            sessionId: 'opencode2-fixture'
          }
        })
        assert.equal(answers.opencode2Prompt.at(-1).value?.prompt, 'Prompt for opencode2')
      }
    }
    if (indexAfterScan) {
      child.send({ type: 'sessionSearch', init: sessionSearch })
    }
    answers.searchReconcile = await request('searchReconcile')
    answers.searchSessions = await request('searchSessions', { request: { query: 'parity' } })
    answers.searchStatus = await request('searchStatus')
    if (indexed) {
      delete answers.searchSessions.at(-1).value?.durationMs
      delete answers.searchStatus.at(-1).value?.lastReconcileAt
      delete answers.searchStatus.at(-1).value?.lastSweepCompletedAt
      assert.ok(
        searchStates.some(({ idle, epoch, status }) => idle && epoch === 1 && status.enabled)
      )
      const ranked = { query: 'phaseword', limit: 1, filters: { agents: ['claude'] } }
      async function query(request) {
        const answer = (await requestSearch(request)).at(-1)
        assert.equal(answer.type, 'result')
        delete answer.value.durationMs
        return answer.value
      }
      function requestSearch(search) {
        return request('searchSessions', { request: search })
      }
      const first = await query(ranked)
      assert.equal(first.hits[0].sessionId, 'phase-deleted')
      const cursor = first.page.cursor
      assert.ok(cursor.startsWith('ss2.'))
      const payload = JSON.parse(Buffer.from(cursor.slice(4), 'base64url').toString('utf8'))
      answers.rankedNext = await query({ ...ranked, cursor })
      assert.equal(answers.rankedNext.hits[0].sessionId, 'phase-older')
      assert.equal(answers.rankedNext.page.hasMore, false)
      const beyond = { ...payload, o: payload.hits.length }
      answers.pastEnd = await query({
        ...ranked,
        cursor: `ss2.${Buffer.from(JSON.stringify(beyond)).toString('base64url')}`
      })
      assert.deepEqual(answers.pastEnd, { kind: 'malformed-cursor' })
      payload.i = '<unique database incarnation>'
      first.page.cursor = payload
      answers.rankedFirst = first
      answers.noHit = await query({ query: 'zzzzwithoutvocabulary' })
      assert.deepEqual(answers.noHit.hits, [])
      answers.filtered = await query({
        query: 'phaseword',
        scope: 'conversation',
        filters: { agents: ['claude'], sort: 'newest', since: olderFixture }
      })
      answers.excluded = await query({ query: 'phaseword', filters: { agents: ['codex'] } })
      assert.deepEqual(answers.excluded.hits, [])
      answers.pathOperator = await query({ query: 'phaseword path:"phase-older.jsonl"' })
      assert.equal(answers.pathOperator.hits[0]?.sessionId, 'phase-older')
      answers.pathOnly = await query({ query: 'path:phase-older.jsonl' })
      assert.equal(answers.pathOnly.hits[0]?.sessionId, 'phase-older')
      answers.spelling = await query({ query: 'phasewrod', debug: true })
      assert.equal(answers.spelling.debug.route, 'typo+or')
      assert.deepEqual(answers.spelling.debug.repairedTerms, ['phaseword'])
      if (providers) {
        for (const agent of [...additional.map(([agent]) => agent), 'opencode2']) {
          const match = await query({ query: 'prompt', filters: { agents: [agent] } })
          assert.equal(match.hits[0]?.sessionId, `${agent}-fixture`)
          answers[`${agent}Search`] = match
        }
      }
      if (providers) {
        answers.budget = await query({ query: 'budgetword', filters: { agents: ['codex'] } })
        // The newest chat indexes first, so its posting lies beyond the shared budget.
        assert.equal(answers.budget.truncated.candidates, true)
        const tied = { query: 'tiebreakword', limit: 2 }
        answers.tiedFirst = await query(tied)
        answers.tiedNext = await query({ ...tied, cursor: answers.tiedFirst.page.cursor })
        const frozen = JSON.parse(
          Buffer.from(answers.tiedFirst.page.cursor.slice(4), 'base64url').toString('utf8')
        )
        answers.tiedFirst.page.cursor = { ...frozen, i: '<unique database incarnation>' }
        answers.journalSearch = await query({ query: 'journal bridge' })
        assert.deepEqual(
          answers.journalSearch.hits.map((hit) => hit.sessionId),
          ['journal-visible']
        )
      }
      await transcript(addedPath, 'phaseword gamma', { id: 'phase-added', time: newestFixture })
      await rm(deletedPath)
      try {
        await request('searchReconcile')
        answers.reconciled = await query({ ...ranked, limit: 20 })
        assert.deepEqual(
          answers.reconciled.hits.map((hit) => hit.sessionId),
          ['phase-added', 'phase-older']
        )
        answers.stale = await query({ ...ranked, cursor })
        assert.equal(answers.stale.kind, 'stale-cursor')
      } finally {
        await rm(addedPath)
        await transcript(deletedPath, 'phaseword alpha', {
          id: 'phase-deleted',
          time: newestFixture
        })
      }
      answers.searchClear = await request('searchClear')
      assert.equal(answers.searchClear.at(-1).value, null)
      await request('searchReconcile')
      const rebuilt = await query({ query: 'phaseword' })
      assert.deepEqual(
        rebuilt.hits.map((hit) => hit.sessionId),
        ['phase-deleted', 'phase-older']
      )
    } else {
      answers.searchClear = await request('searchClear')
    }
    answers.invalidate = await exchange(
      { type: 'invalidate', generation: 1, paths: [parent] },
      (message) => message.type === 'invalidated'
    )

    if (native && !controlOnly) {
      for (const [operation, body] of [
        ['scan', { options: { ...roots, copilotSessionsDir: projects } }],
        ['titles', { requests: [{ agent: 'copilot', sessionId }] }],
        ['firstPrompt', { request: { agent: 'copilot', filePath: parent } }],
        ['subagents', { request: { agent: 'pi', parentFilePath: parent } }]
      ]) {
        const answered = await exchange(
          { type: 'request', id: ++nextId, operation, ...body },
          (message) => message.type === 'needsNode'
        )
        assert.deepEqual(answered.at(-1), { type: 'needsNode' })
      }
    }

    const disconnected = once(child, 'disconnect')
    child.send({ type: 'shutdown' })
    const shutdown = new AbortController()
    try {
      await Promise.race([
        disconnected,
        delay(5000, undefined, { signal: shutdown.signal }).then(() => {
          throw new Error('Scanner did not shut down')
        })
      ])
    } finally {
      shutdown.abort()
    }
    return answers
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
    }
    await exit.catch(() => {})
  }
}

try {
  if (providers) {
    await seedProviderFixtures({ roots, workspace, olderFixture })
    if (!indexed) {
      await seedScopedFixtures({ roots, scoped, other: join(fixture, 'other'), olderFixture })
    }
    if (indexed) {
      seedJournalFixtures(roots.orcaJournalDbPath, workspace, olderFixture)
    }
  }
  if (bulk) {
    await bulkTranscripts()
  }
  if (indexed) {
    const metadata = join(projects, 'synthetic', 'metadata-only.jsonl')
    await mkdir(dirname(metadata), { recursive: true })
    await writeFile(
      metadata,
      JSON.stringify({
        type: 'custom-title',
        customTitle: 'Fixture metadata',
        sessionId: 'metadata-only'
      })
    )
    await utimes(metadata, olderFixture, olderFixture)
    await transcript(deletedPath, 'phaseword alpha', { id: 'phase-deleted', time: newestFixture })
    await transcript(join(projects, 'synthetic', 'phase-older.jsonl'), 'phaseword gamma', {
      id: 'phase-older',
      time: olderFixture
    })
    await writeIdentifierFixture(
      join(projects, 'synthetic', 'identifier-shadow.jsonl'),
      new Date('2025-12-29T23:00:00Z')
    )
  }
  await transcript(parent, prompt, {
    extra: [
      JSON.stringify({
        type: 'system',
        content: '<task-notification><task-id>fixture</task-id><status>completed</status>'
      }),
      JSON.stringify({
        type: 'last-prompt',
        lastPrompt:
          'You are working inside Orca, a multi-agent IDE.\nYour task ID is: task_claude_fixture\n=== TASK ===\nFixture task body'
      })
    ]
  })
  await transcript(subagent, 'Synthetic child prompt')
  await writeFile(
    subagent.replace(/\.jsonl$/, '.meta.json'),
    JSON.stringify({ description: 'Synthetic child description', agentType: 'Explore' })
  )
  const node = await run(electronArg, false)
  if (!controlOnly && !(indexed && providers)) {
    const parentSession = node.scan.find((message) => message.type === 'sessions')?.sessions[0]
    assert.equal(parentSession?.sessionId, sessionId)
    assert.equal(parentSession?.subagentTranscriptCount, 1)
    if (bulk) {
      assert.deepEqual(
        node.scan.slice(0, -1).map((page) => page.sessions.length),
        [200, 200, 101]
      )
      assert.equal(node.scan.at(-1).value.result.issues[0]?.messageCode, 'transcriptTooLarge')
      assert.equal(node.scoped[0].sessions.length, 24)
      assert.equal(node.scopeOnly[0].sessions.length, 12)
    }
    assert.equal(node.titles.at(-1).value.titles[0].title, prompt)
    const child = node.subagents.at(-1).value.sessions[0]
    assert.deepEqual(child.subagent, {
      parentSessionId: sessionId,
      agentType: 'Explore',
      status: 'completed'
    })
    assert.equal(child.title, 'Synthetic child description')
    assert.deepEqual(node.firstPrompt.at(-1).value, { prompt })
  }
  if (indexed) {
    const result = node.searchSessions.at(-1).value
    assert.equal(result?.kind, 'results')
    assert.equal(result.hits[0]?.sessionId, sessionId)
    assert.equal(node.searchStatus.at(-1).value.enabled, true)
  } else {
    assert.deepEqual(node.searchSessions.at(-1).value, { kind: 'unavailable', reason: 'disabled' })
    assert.equal(node.searchStatus.at(-1).value.enabled, false)
    assert.equal(node.searchClear.at(-1).type, 'error')
  }
  assert.equal(node.searchReconcile.at(-1).value, null)
  assert.deepEqual(node.invalidate, [{ type: 'invalidated', generation: 1 }])
  const workload = controlOnly
    ? 'four disabled-search requests'
    : indexed
      ? 'seven indexed request fixtures'
      : 'all eight request fixtures'
  console.log(`Node passed ${workload} and invalidation`)
  if (rustArg) {
    assertParity(await run(rustArg, true), node)
    console.log(`Rust matched Node on ${workload} and invalidation`)
    if (indexed) {
      assertParity(...indexedRows(fixture), 'indexedRows')
      assertParity(...indexedDetailRows(fixture), 'indexedDetailRows')
      assertParity(...indexedOrder(fixture), 'indexedOrder')
      const rustReadsNode = await run(rustArg, true, join(fixture, 'node-index.db'))
      const nodeReadsRust = await run(electronArg, false, join(fixture, 'rust-index.db'))
      if (providers) {
        assert.ok(rustReadsNode.generation > 0 && nodeReadsRust.generation > 0)
        delete rustReadsNode.generation
        delete nodeReadsRust.generation
      }
      assertParity(rustReadsNode, nodeReadsRust)
      console.log('Each implementation opened and queried the other SQLite index')
    }
  }
  if (bulk) {
    const { issues } = node.scan.at(-1).value.result
    const { contentBytesRead } = node.scan.at(-1).value.work
    console.log(
      `Global scan: 501 sessions across 3 pages, ${issues.length} issue, ${contentBytesRead} transcript bytes read`
    )
  }
} finally {
  await rm(fixture, { recursive: true, force: true })
}
