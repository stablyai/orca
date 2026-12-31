import { mkdirSync, renameSync } from 'node:fs'
import { chmod, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { ClaudeStreamJsonConnectionHandlers } from '../claude/claude-stream-json-connection'
import type { CodexAppServerConnectionHandlers } from '../codex/app-server/codex-app-server-connection-types'
import { ClaudeStructuredSessionAdapter } from '../claude/structured/claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../claude/structured/launch/claude-structured-launch-resolution'
import { CodexStructuredSessionAdapter } from '../codex/structured/session-lifecycle/codex-structured-session-adapter'
import { scanClaudeUsageFiles } from '../claude-usage/scanner'
import { scanCodexUsageFiles } from '../codex-usage/scanner'
import { resolveCodexAutomationRunUsage } from '../codex-usage/codex-automation-run-attribution'
import { recordCodexBackgroundUsage } from './background-run-usage'

// The scans read the home folder, some of it at import: it must never be the real one.
const root = await vi.hoisted(async () => {
  const { mkdtempSync, realpathSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'orca-background-usage-')))
  for (const name of ['HOME', 'USERPROFILE', 'ORCA_USER_DATA_PATH', 'CODEX_HOME']) {
    vi.stubEnv(name, dir)
  }
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  return dir
})
const NOW = '2026-12-26T12:00:00.000Z'
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
})
afterAll(async () => {
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

const folder = join(root, 'release-notes')
const worktrees = [
  { repoId: 'r', worktreeId: 'r::release-notes', path: folder, displayName: 'Release notes' }
]
const acquire = (agent: 'claude' | 'codex', sessionId: string) => ({
  identity: { sessionId, workspaceId: 'w', hostId: 'local', agent, providerHandle: null },
  fence: 1,
  spawnToken: 'spawn',
  events: { appendItem: () => {}, appendTombstone: () => {}, publish: () => {} }
})

async function openClaude(session_id: string, readOnly?: 'look-around' | 'reply-only') {
  let handlers: ClaudeStreamJsonConnectionHandlers = {}
  const adapter = new ClaudeStructuredSessionAdapter({
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/invented/claude',
      options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: session_id },
      cwd: folder,
      claudeConfigDir: root,
      providerSessionId: session_id,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: false,
      ...(readOnly ? { readOnly } : {})
    }),
    openConnection: async (_launch, opened) => {
      handlers = opened ?? {}
      return {
        pid: 4243,
        spawned: Promise.resolve(),
        closed: false,
        exitVerdict: { root: 'live', tree: 'live' },
        send: async () => {},
        close: async () => true,
        interrupt: async () => undefined,
        cancelAsyncMessage: async () => false,
        setModel: async () => {},
        setPermissionMode: async () => {},
        applyFlagSettings: async () => {},
        stopTask: async () => {},
        backgroundTask: async () => false,
        supportedModels: async () => [],
        mcpServerStatus: async () => [],
        initializationResult: async () => ({
          commands: [],
          output_style: 'default',
          available_output_styles: ['default'],
          models: [],
          account: {}
        }),
        getSettings: async () => ({}),
        getContextUsage: () => Promise.reject(new Error('not needed')),
        renameSession: async () => {}
      }
    }
  })
  await adapter.acquire(acquire('claude', session_id))
  return (id: string, inputTokens: number, outputTokens: number | 'cancelled') => {
    const frame = { session_id, parent_tool_use_id: null }
    const usage = {
      input_tokens: inputTokens,
      cache_read_input_tokens: 1_000,
      output_tokens: 1,
      inference_geo: 'secret-region'
    }
    const message = { id, role: 'assistant', model: 'claude-sonnet-4-6', usage }
    const stream = (event: object) =>
      handlers.onMessage?.({ ...frame, type: 'stream_event', uuid: `${id}-stream`, event })
    stream({ type: 'message_start', message })
    if (outputTokens === 'cancelled') {
      return
    }
    // One reply arrives once per content block, then its final count.
    for (const text of ['Secret words', 'More secret words']) {
      handlers.onMessage?.({
        ...frame,
        type: 'assistant',
        uuid: `${id}-${text.length}`,
        request_id: `req-${id}`,
        message: { ...message, content: [{ type: 'text', text }] }
      })
    }
    stream({ type: 'message_delta', usage: { ...usage, output_tokens: outputTokens } })
    stream({ type: 'message_stop' })
  }
}

async function openCodex(threadId: string, ephemeral?: true) {
  let handlers: CodexAppServerConnectionHandlers = {}
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => ({
      command: 'codex',
      args: ['app-server'],
      cwd: folder,
      codexHome: root,
      resumeThreadId: null,
      ...(ephemeral ? { ephemeral } : {})
    }),
    openConnection: async (_launch, opened) => {
      handlers = opened ?? {}
      await handlers.onSpawned?.(42_000)
      return {
        pid: 42_000,
        closed: false,
        request: async (method: string) =>
          method === 'thread/start'
            ? { thread: { id: threadId, turns: [] }, model: 'gpt-5-codex', cwd: folder }
            : method.endsWith('/list')
              ? { data: [] }
              : {},
        notify: () => {},
        respond: () => true,
        respondWithError: () => {},
        close: async () => true
      }
    },
    readProcessStartTime: async () => 1,
    sharedServers: () => false
  })
  const { acquisitionGeneration } = await adapter.acquire(acquire('codex', threadId))
  const { signal } = new AbortController()
  await adapter.open({ sessionId: threadId, fence: 1, acquisitionGeneration, signal })
  const counts = (inputTokens: number, outputTokens: number) => ({
    inputTokens,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens,
    reasoningOutputTokens: 0,
    totalTokens: inputTokens + outputTokens
  })
  return (total: [number, number], last: [number, number]) =>
    handlers.onNotification?.('thread/tokenUsage/updated', {
      threadId,
      turnId: 'turn-1',
      tokenUsage: { total: counts(...total), last: counts(...last), modelContextWindow: 1 }
    })
}

/** A session file the agent saved itself. */
async function saveSession(path: string[], rows: object[]): Promise<void> {
  await mkdir(join(root, ...path.slice(0, -1)), { recursive: true })
  await writeFile(join(root, ...path), rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
}

const savedRollout = (threadId: string, turnId: string, counts: object) => {
  const timestamp = NOW
  const info = { total_token_usage: counts, last_token_usage: counts }
  return saveSession(
    ['.codex', 'sessions', '2026', '12', '26', `rollout-2026-12-26T10-00-00-${threadId}.jsonl`],
    [
      {
        type: 'session_meta',
        timestamp,
        payload: { id: threadId, session_id: threadId, cwd: folder }
      },
      { type: 'turn_context', timestamp, payload: { turn_id: turnId, model: 'gpt-5-codex' } },
      { type: 'event_msg', timestamp, payload: { type: 'token_count', info } }
    ]
  )
}

it('counts a Claude run once, even if its agent also saves it, and leaves a saved chat to its own', async () => {
  const sessionId = '00000000-0000-4000-8000-0000000000a1'
  const reply = await openClaude(sessionId, 'look-around')
  reply('msg_1', 100, 40)
  reply('msg_cancelled', 50, 'cancelled')
  reply('msg_2', 200, 60)
  const savedChat = await openClaude('00000000-0000-4000-8000-0000000000a2')
  savedChat('msg_3', 9_000, 9_000)
  const usage = { input_tokens: 100, cache_read_input_tokens: 1_000, output_tokens: 40 }
  await saveSession(
    ['.claude', 'projects', 'release-notes', `${sessionId}.jsonl`],
    [
      {
        type: 'assistant',
        sessionId,
        requestId: 'req-msg_1',
        timestamp: NOW,
        cwd: folder,
        message: { id: 'msg_1', model: 'claude-sonnet-4-6', usage }
      }
    ]
  )

  let scan = await scanClaudeUsageFiles(worktrees)
  await vi.waitFor(async () => {
    scan = await scanClaudeUsageFiles(worktrees)
    expect(scan.dailyAggregates).toMatchObject([
      {
        model: 'claude-sonnet-4-6',
        worktreeId: 'r::release-notes',
        inputTokens: 350,
        outputTokens: 101,
        cacheReadTokens: 3_000
      }
    ])
  })
  // A restart rescans the same files.
  const again = await scanClaudeUsageFiles(worktrees, scan.processedFiles)
  expect(again.dailyAggregates).toEqual(scan.dailyAggregates)
  const dir = join(root, 'background-run-usage', 'claude')
  expect(await readdir(dir)).toEqual([`${sessionId}.jsonl`])
  expect(await readFile(join(dir, `${sessionId}.jsonl`), 'utf8')).not.toMatch(/secret/i)
})

it('counts a Codex run once and keeps the usage of an automation run beside it', async () => {
  const startedAt = Date.parse(NOW)
  const counts = { input_tokens: 100, output_tokens: 40, total_tokens: 140 }
  await savedRollout('thread-automation', 'turn-automation', counts)
  const report = await openCodex('thread-background', true)
  report([100, 40], [100, 40])
  report([100, 40], [100, 40])
  report([300, 100], [200, 60])
  await savedRollout('thread-background', 'turn-1', counts)
  const reportBeside = await openCodex('thread-beside', true)
  reportBeside([10, 4], [10, 4])
  const savedChat = await openCodex('thread-saved')
  savedChat([9_000, 9_000], [9_000, 9_000])

  let scan = await scanCodexUsageFiles(worktrees, [])
  await vi.waitFor(async () => {
    scan = await scanCodexUsageFiles(worktrees, [])
    expect(scan.dailyAggregates).toMatchObject([
      {
        model: 'gpt-5-codex',
        worktreeId: 'r::release-notes',
        inputTokens: 410,
        outputTokens: 144,
        totalTokens: 554
      }
    ])
  })
  const again = await scanCodexUsageFiles(worktrees, scan.processedFiles)
  expect(again.dailyAggregates).toEqual(scan.dailyAggregates)

  const run = { worktreeId: 'r::release-notes', terminalSessionId: null, startedAt }
  const scanState = {
    enabled: true,
    lastScanStartedAt: null,
    lastScanCompletedAt: null,
    lastScanError: null
  }
  expect(
    await resolveCodexAutomationRunUsage(
      { ...run, providerSessionId: 'thread-automation', completedAt: startedAt },
      {
        getState: () => ({ schemaVersion: 1, worktreeFingerprint: null, ...scan, scanState }),
        refresh: async () => scanState,
        isScanning: () => false
      }
    )
  ).toMatchObject({ status: 'known', totalTokens: 140 })
})

it('counts a Codex report that lacks its total or its last count', async () => {
  const [first, second] = [
    { inputTokens: 100, outputTokens: 40, totalTokens: 140 },
    { inputTokens: 200, outputTokens: 60, totalTokens: 260 }
  ]
  const run = { cwd: folder, model: 'gpt-5-codex' }
  const report = (threadId: string, tokenUsage: object) =>
    recordCodexBackgroundUsage({ threadId, turnId: 'turn-1', tokenUsage }, threadId, run)
  report('thread-total-only', { total: first })
  report('thread-total-only', { total: second })
  report('thread-last-only', { last: first })
  report('thread-last-only', { last: second })
  await vi.waitFor(async () => {
    const { sessions } = await scanCodexUsageFiles(worktrees, [])
    const totalOf = (id: string) => sessions.find((s) => s.sessionId === id)?.totalTokens
    expect([totalOf('thread-total-only'), totalOf('thread-last-only')]).toEqual([260, 400])
  })
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'still counts saved sessions when a background file or folder is unreadable',
  async () => {
    const dir = join(root, 'background-run-usage')
    const totals = async () => [
      (await scanClaudeUsageFiles(worktrees)).dailyAggregates[0]?.inputTokens,
      (await scanCodexUsageFiles(worktrees, [])).dailyAggregates[0]?.totalTokens
    ]
    const locked = [
      join(dir, 'claude', '00000000-0000-4000-8000-0000000000a1.jsonl'),
      join(dir, 'codex', 'thread-background.jsonl')
    ]
    await Promise.all(locked.map((path) => chmod(path, 0o000)))
    expect(await totals()).toEqual([100, 954])
    await chmod(join(dir, 'claude'), 0o000)
    await chmod(join(dir, 'codex'), 0o000)
    const withoutFolders = await totals()
    await chmod(join(dir, 'claude'), 0o700)
    await chmod(join(dir, 'codex'), 0o700)
    expect(withoutFolders).toEqual([100, 280])
  }
)

const meta = (id: string) => ({ type: 'session_meta', payload: { id, cwd: folder } })
const turn = (day: string, turnId: string, total: number) => {
  const timestamp = new Date(`${day}T12:00:00`).toISOString()
  const info = { total_token_usage: { input_tokens: total } }
  return [
    { type: 'turn_context', timestamp, payload: { turn_id: turnId, model: 'gpt-5.1-codex' } },
    { type: 'event_msg', timestamp, payload: { type: 'token_count', info } }
  ]
}

it('keeps original Codex usage dates when a newer fork is archived', async () => {
  const original = '00000000-0000-4000-8000-0000000000b1'
  const fork = '00000000-0000-4000-8000-0000000000b2'
  const activeFork = '00000000-0000-4000-8000-0000000000b3'
  const originalPath = [
    '.codex',
    'sessions',
    '2026',
    '11',
    '01',
    `rollout-2026-11-01T12-00-00-${original}.jsonl`
  ]
  await saveSession(originalPath, [
    meta(original),
    ...turn('2026-11-01', 'first', 100),
    ...turn('2026-11-02', 'second', 160)
  ])
  const before = await scanCodexUsageFiles(worktrees, [])
  await saveSession(
    ['.codex', 'sessions', '2026', '12', '01', `rollout-2026-12-01T12-00-00-${activeFork}.jsonl`],
    [meta(activeFork), ...turn('2026-12-01', 'first', 100), ...turn('2026-12-01', 'second', 160)]
  )
  await saveSession(
    ['.codex', 'archived_sessions', `rollout-2026-12-29T12-00-00-${fork}.jsonl`],
    [
      meta(fork),
      ...turn('2026-12-29', 'first', 100),
      ...turn('2026-12-29', 'second', 160),
      ...turn('2026-12-29', 'new', 190)
    ]
  )

  const incremental = await scanCodexUsageFiles(worktrees, before.processedFiles)
  const cold = await scanCodexUsageFiles(worktrees, [])
  for (const scan of [incremental, cold]) {
    expect(scan.dailyAggregates.filter((row) => row.model === 'gpt-5.1-codex')).toMatchObject([
      { day: '2026-11-01', totalTokens: 100 },
      { day: '2026-11-02', totalTokens: 60 },
      { day: '2026-12-29', totalTokens: 30 }
    ])
    expect(scan.sessions.filter((row) => [original, fork].includes(row.sessionId))).toMatchObject([
      { sessionId: fork, totalTokens: 30 },
      { sessionId: original, totalTokens: 160 }
    ])
  }

  // Rewrite in place so both unchanged forks must reclaim the released turns.
  await saveSession(originalPath, [meta(original)])
  const reclaimed = await scanCodexUsageFiles(worktrees, incremental.processedFiles)
  const fresh = await scanCodexUsageFiles(worktrees, [])
  for (const scan of [reclaimed, fresh]) {
    expect(scan.sessions.filter((row) => [activeFork, fork].includes(row.sessionId))).toMatchObject(
      [
        { sessionId: fork, totalTokens: 30 },
        { sessionId: activeFork, totalTokens: 160 }
      ]
    )
  }
})

it('lets a cached archived fork reclaim released Codex usage before a newly discovered fork', async () => {
  const original = '00000000-0000-4000-8000-0000000000c1'
  const older = '00000000-0000-4000-8000-0000000000c2'
  const newer = '00000000-0000-4000-8000-0000000000c3'
  const originalPath = [
    '.codex',
    'sessions',
    '2026',
    '11',
    '03',
    `rollout-2026-11-03T12-00-00-${original}.jsonl`
  ]
  const saveFork = (id: string, day: string) =>
    saveSession(
      ['.codex', 'archived_sessions', `rollout-${day}T12-00-00-${id}.jsonl`],
      [meta(id), ...turn(day, 'kept', 100), ...turn(day, 'released', 160)]
    )
  const kept = [meta(original), ...turn('2026-11-03', 'kept', 100)]
  await saveSession(originalPath, [...kept, ...turn('2026-11-03', 'released', 160)])
  await saveFork(older, '2026-11-04')
  const before = await scanCodexUsageFiles(worktrees, [])

  await saveSession(originalPath, kept)
  await saveFork(newer, '2026-11-05')
  const incremental = await scanCodexUsageFiles(worktrees, before.processedFiles)
  const cold = await scanCodexUsageFiles(worktrees, [])
  for (const scan of [incremental, cold]) {
    expect(
      scan.sessions.filter((row) => [original, older, newer].includes(row.sessionId))
    ).toMatchObject([
      { sessionId: older, totalTokens: 60 },
      { sessionId: original, totalTokens: 100 }
    ])
  }
})

it('counts turns for the original, not its fork, when the original is archived while a scan runs', async () => {
  const original = '00000000-0000-4000-8000-0000000000d1'
  const fork = '00000000-0000-4000-8000-0000000000d2'
  const day = join(root, '.codex', 'sessions', '2026', '11', '06')
  const name = `rollout-2026-11-06T12-00-00-${original}.jsonl`
  const first = [meta(original), ...turn('2026-11-06', 'shared', 100)]
  const path = ['.codex', 'sessions', '2026', '11', '06', name]
  await saveSession(path, first)
  const before = await scanCodexUsageFiles(worktrees, [])
  await saveSession(path, [...first, ...turn('2026-11-08', 'later', 160)])
  await saveSession(
    ['.codex', 'sessions', '2026', '11', '10', `rollout-2026-11-10T12-00-00-${fork}.jsonl`],
    [
      meta(fork),
      ...turn('2026-11-10', 'shared', 100),
      ...turn('2026-11-10', 'later', 160),
      ...turn('2026-11-10', 'own', 190)
    ]
  )

  const archive = join(root, '.codex', 'archived_sessions')
  mkdirSync(archive, { recursive: true })
  let archived = false
  const scan = await scanCodexUsageFiles(worktrees, before.processedFiles, () => {
    if (!archived) {
      archived = true
      renameSync(join(day, name), join(archive, name))
    }
  })
  expect(scan.sessions.filter((row) => [original, fork].includes(row.sessionId))).toMatchObject([
    { sessionId: fork, totalTokens: 30 },
    { sessionId: original, totalTokens: 160 }
  ])
  expect(scan.dailyAggregates.filter((row) => /^2026-11-(06|08|10)$/.test(row.day))).toMatchObject([
    { day: '2026-11-06', totalTokens: 100 },
    { day: '2026-11-08', totalTokens: 60 },
    { day: '2026-11-10', totalTokens: 30 }
  ])
})
