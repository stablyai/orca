import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  decodePersistedAgentSessionProviderHandleChain,
  encodePersistedAgentSessionProviderHandleChain
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { ForeignSqliteReaderClient } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-client'
import type { ForeignSqliteReaderRequest } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import * as foreignReads from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { readCodexGoneRunRollout } from '../../../foreign-sqlite-readers/readers/codex-gone-run-rollout'
import {
  openStructuredAgentSessionConversationJournal,
  type StructuredAgentSessionGoneRun
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import {
  NOW,
  record
} from '../../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import SyncDatabase from '../../../sqlite/sync-database'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import * as homes from '../../configuration/homes/codex-home-paths'
import { codexProviderHandleLink } from '../acquisition/codex-structured-owner-identity'
import { catchUpCodexGoneRun, findMatchedUsageLimitEnd } from './codex-gone-run-catch-up'
import { extractCodexDatedPlainRolloutSuffix } from './codex-gone-run-rollout'

vi.mock('node:fs/promises', { spy: true })

const threadId = '12345678-1234-1234-1234-123456789abc'
const replacementId = '98765432-1111-2222-3333-123456789abc'
const stem = `2023/11/14/rollout-2023-11-14T22-13-20-${threadId}`
const hint = `${stem}.jsonl`
const replacement = `${stem}_${replacementId}.jsonl`
const failedAt = NOW + 5_000
const resetsAt = NOW + 60_000
const row = (payload: object, time = failedAt) =>
  JSON.stringify({ type: 'event_msg', timestamp: new Date(time).toISOString(), payload })
const token = row({
  type: 'token_count',
  rate_limits: { limit_id: 'codex', primary: { used_percent: 100, resets_at: resetsAt / 1000 } }
})
const end = (turnId?: string) =>
  row({
    type: 'task_complete',
    ...(turnId === undefined ? {} : { turn_id: turnId }),
    error: { codex_error_info: 'usage_limit_exceeded', message: 'Quota hit' }
  })
const rollout = `${token}\n${end('root')}`

let temp: string
let home: string
const closeJournals: (() => Promise<void>)[] = []
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'orca-codex-gone-'))
  home = join(temp, 'provider')
  mkdirSync(home)
  vi.stubEnv('CODEX_SQLITE_HOME', '')
  vi.spyOn(homes, 'resolveOrcaManagedCodexHomePath').mockReturnValue(join(temp, 'managed'))
  vi.spyOn(homes, 'getSystemCodexHomePath').mockReturnValue(join(temp, 'system'))
  vi.spyOn(foreignReads, 'readCodexGoneRunRolloutFromWorker').mockImplementation(
    (codexHomePath, sqliteHomeEnv, threadId) =>
      readCodexGoneRunRollout({ codexHomePath, sqliteHomeEnv, threadId })
  )
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const close of closeJournals.splice(0)) {
    await close()
  }
  await closeTestAgentSessionDatabase(join(temp, 'journal'))
  rmSync(temp, { recursive: true, force: true })
})

function writeRollout(suffix: string, text = rollout, sessions = join(home, 'sessions')) {
  const path = join(sessions, suffix)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function createDb(directory: string, path: string | null, pk = true): SyncDatabase {
  mkdirSync(directory, { recursive: true })
  const db = new SyncDatabase(join(directory, 'state_5.sqlite'))
  db.exec(`CREATE TABLE threads (id TEXT ${pk ? 'PRIMARY KEY' : ''}, rollout_path TEXT)`)
  db.prepare('INSERT INTO threads VALUES (?, ?)').run(threadId, path)
  return db
}

async function runningRoot(suffix?: string) {
  const journalDatabase = await openTestAgentSessionDatabase(join(temp, 'journal'))
  const { logger } = recordingStructuredAgentSessionLogger()
  const view = agentSessionConversationView({
    ...record({
      chain: [
        codexProviderHandleLink({
          threadId,
          fence: 1,
          resumed: false,
          observedAt: NOW,
          ...(suffix === undefined ? {} : { codexRolloutSuffix: suffix })
        })
      ]
    }),
    accountHome: { variable: 'CODEX_HOME', path: home }
  })
  const {
    session: { journal }
  } = await openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view, {
    acquisition: true
  })
  closeJournals.push(() => journal.close())
  const turn = await journal.appendItem(
    { provider: 'orca', clientMessageId: 'root' },
    { kind: 'turn', turnId: 'root', state: 'running', startedAt: NOW },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const runningItem = (await journal.reads.runningTurn({ root: true }))?.item
  const input: StructuredAgentSessionGoneRun = { record: view, journal, runningItem, logger }
  return { input, journal, itemId: turn.itemId }
}

it('matches the saved turn end and epoch, with timestamp fallback limited to indexed evidence', () => {
  const failure = { at: failedAt, resetsAt, message: 'Quota hit' }
  expect(findMatchedUsageLimitEnd(`partial\n${rollout}`, 'root', NOW, false)).toEqual(failure)
  expect(findMatchedUsageLimitEnd(token, 'root', NOW)).toBeNull()
  expect(findMatchedUsageLimitEnd(rollout, 'different', NOW)).toBeNull()
  expect(
    findMatchedUsageLimitEnd(
      `${rollout}\n${row({ type: 'task_started' }, failedAt + 1)}`,
      'root',
      NOW
    )
  ).toBeNull()
  expect(findMatchedUsageLimitEnd(`${token}\n${end()}`, 'root', NOW)).toEqual(failure)
  expect(findMatchedUsageLimitEnd(`${token}\n${end()}`, 'root', NOW, false)).toBeNull()
  expect(findMatchedUsageLimitEnd(`${token}\n${end()}`, 'root', 0)).toBeNull()
})

it('keeps only a validated relative suffix through provider link storage', () => {
  const extended = `\\\\?\\C:\\foreign\\sessions\\${replacement.replaceAll('/', '\\')}`
  const suffix = extractCodexDatedPlainRolloutSuffix(extended, threadId.toUpperCase())
  expect(suffix).toBe(replacement)
  const link = codexProviderHandleLink({
    threadId,
    fence: 1,
    resumed: false,
    observedAt: NOW,
    codexRolloutSuffix: suffix!
  })
  const stored = encodePersistedAgentSessionProviderHandleChain([link])
  expect(
    decodePersistedAgentSessionProviderHandleChain(JSON.parse(JSON.stringify(stored)))
  ).toEqual([link])
  expect(
    decodePersistedAgentSessionProviderHandleChain([{ ...stored[0], codexRolloutSuffix: 99 }])?.[0]
      ?.handle.nativeId
  ).toBe(threadId)
  for (const path of [
    `//wsl.localhost/Ubuntu/sessions/${hint}`,
    `\\\\server\\share\\sessions/${hint}`,
    `\\\\?\\UNC\\server\\share\\sessions/${hint}`,
    `\\\\.\\C:\\sessions/${hint}`,
    `/home/../sessions/${hint}`,
    `/archived_sessions/${hint}`,
    `/notsessions/${hint}`,
    `/sessions/${hint}.zst`,
    `/sessions/${stem}_bad.jsonl`,
    `/sessions/${hint}/more`,
    `/sessions/${hint}:`,
    `/sessions/${hint}\0`,
    `/${'z'.repeat(4096)}/sessions/${hint}`
  ]) {
    expect(extractCodexDatedPlainRolloutSuffix(path, threadId)).toBeUndefined()
  }
})

it('uses relative sqlite_home ahead of env and rejects invalid homes, schemas and rows', async () => {
  createDb(join(temp, 'shared'), `/previous/sessions/${replacement}`).close()
  const config = join(home, 'config.toml')
  const lookup = (sqliteHomeEnv: string | null = null) =>
    readCodexGoneRunRollout({ codexHomePath: home, sqliteHomeEnv, threadId })
  writeFileSync(config, 'sqlite_home = "../shared"\n')
  await expect(lookup('relative-env')).resolves.toEqual({ status: 'found', suffix: replacement })
  writeFileSync(config, 'sqlite_home = false\n')
  await expect(lookup(join(temp, 'shared'))).resolves.toEqual({ status: 'unsupported' })
  writeFileSync(config, Buffer.alloc(4 * 1024 * 1024 + 1))
  await expect(lookup(join(temp, 'shared'))).resolves.toEqual({ status: 'unavailable' })
  rmSync(config)
  await expect(lookup('relative-env')).resolves.toEqual({ status: 'unsupported' })
  await expect(lookup(join(temp, 'shared'))).resolves.toEqual({
    status: 'found',
    suffix: replacement
  })
  await expect(lookup()).resolves.toEqual({ status: 'absent' })
  createDb(join(temp, 'bad-schema'), `/sessions/${hint}`, false).close()
  createDb(join(temp, 'null'), null).close()
  await expect(lookup(join(temp, 'bad-schema'))).resolves.toEqual({ status: 'unsupported' })
  await expect(lookup(join(temp, 'null'))).resolves.toEqual({ status: 'unsupported' })
  await expect(
    readCodexGoneRunRollout({
      codexHomePath: home,
      sqliteHomeEnv: join(temp, 'shared'),
      threadId: replacementId
    })
  ).resolves.toEqual({ status: 'absent' })
})

it.skipIf(process.platform === 'win32')(
  'rejects a FIFO config and a chained nonlocal symlink',
  async () => {
    const config = join(home, 'config.toml')
    const lookup = () =>
      readCodexGoneRunRollout({ codexHomePath: home, sqliteHomeEnv: null, threadId })
    execFileSync('mkfifo', [config])
    await expect(lookup()).resolves.toEqual({ status: 'unsupported' })
    rmSync(config)
    symlinkSync('//wsl.localhost/Ubuntu/config.toml', join(home, 'indirect'))
    symlinkSync('indirect', config)
    await expect(lookup()).resolves.toEqual({ status: 'unsupported' })
  }
)

it('does not fall back from authoritative unsupported or missing rollouts to the hint', async () => {
  const { input, journal } = await runningRoot(hint)
  writeRollout(hint)
  const db = createDb(home, `/previous/sessions/${replacement}.zst`)
  try {
    await expect(catchUpCodexGoneRun(input)).resolves.toBeUndefined()
    expect(await journal.reads.runningTurn({ root: true })).not.toBeNull()
    db.prepare('UPDATE threads SET rollout_path = ?').run(`/previous/sessions/${replacement}`)
    await expect(catchUpCodexGoneRun(input)).resolves.toBeUndefined()
    expect(await journal.reads.usageLimitCut()).toBeNull()
    writeRollout(replacement)
    await catchUpCodexGoneRun(input)
    expect(await journal.reads.usageLimitCut()).toMatchObject({ turnEndedAt: failedAt, resetsAt })
  } finally {
    db.close()
  }
})

it('rebases a hint through a shared sessions link and preserves a terminal status outside the tail', async () => {
  const { input, journal, itemId } = await runningRoot(hint)
  const shared = join(temp, 'shared-sessions')
  writeRollout(hint, `${token}\n${end()}`, shared)
  symlinkSync(shared, join(home, 'sessions'), process.platform === 'win32' ? 'junction' : 'dir')
  await catchUpCodexGoneRun(input)
  expect(await journal.reads.usageLimitCut()).toBeNull()
  expect(await journal.reads.runningTurn({ root: true })).not.toBeNull()
  writeRollout(hint, rollout, shared)
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'old-limit' },
    {
      kind: 'status',
      tone: 'warning',
      ...agentSessionFailureWords(agentSessionFailureFact('usageLimitReached'), { surface: 'row' })
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: itemId }, observedAt: failedAt }
  )
  for (let n = 0; n < 33; n++) {
    await journal.appendItem(
      { provider: 'orca', clientMessageId: `note-${n}` },
      { kind: 'status', tone: 'info', text: 'later journal row' },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
  await catchUpCodexGoneRun(input)
  expect(await journal.reads.itemBody(itemId)).toMatchObject({
    state: 'completed',
    outcome: 'failure',
    completedAt: failedAt
  })
  expect(await journal.reads.item(`codex-rollout-usage-limit:${itemId}`)).toBeNull()
})

it('defers a locked database and cannot commit through a newer journal fence', async () => {
  const { input, journal } = await runningRoot(hint)
  writeRollout(hint)
  const db = createDb(home, `/previous/sessions/${hint}`)
  try {
    db.exec('BEGIN EXCLUSIVE')
    await expect(catchUpCodexGoneRun(input)).resolves.toBe('incomplete')
    db.exec('ROLLBACK')
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'new-fence' },
      { kind: 'status', tone: 'info', text: 'new generation' },
      { fence: 2, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await expect(catchUpCodexGoneRun(input)).resolves.toBe('incomplete')
    expect(await journal.reads.usageLimitCut()).toBeNull()
  } finally {
    db.close()
  }
})

it('keeps a coalesced worker request alive when one caller cancels', async (test) => {
  const { input, journal } = await runningRoot()
  writeRollout(replacement)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const read = vi.fn(async (request: ForeignSqliteReaderRequest) => {
    started.resolve()
    await release.promise
    return { id: request.id, ok: true, value: { status: 'found', suffix: replacement } }
  })
  const worker = inProcessWorker(read)
  const client = new ForeignSqliteReaderClient({ workerFactory: worker.factory })
  test.onTestFinished(async () => {
    client.dispose()
  })
  vi.mocked(foreignReads.readCodexGoneRunRolloutFromWorker).mockImplementation(
    (codexHomePath, sqliteHomeEnv, threadId) =>
      client.readCodexGoneRunRollout({ codexHomePath, sqliteHomeEnv, threadId })
  )
  const canceled = new AbortController()
  const first = catchUpCodexGoneRun({ ...input, signal: canceled.signal })
  const second = catchUpCodexGoneRun(input)
  await started.promise
  canceled.abort()
  await expect(first).resolves.toBe('incomplete')
  release.resolve()
  await second
  expect(await journal.reads.usageLimitCut()).toMatchObject({ turnEndedAt: failedAt })
  expect(read).toHaveBeenCalledTimes(1)
})

it('maps a queued deadline and a crashed worker to unavailable', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const worker = inProcessWorker<ForeignSqliteReaderRequest>((request) => ({
    id: request.id,
    ok: true,
    value: { status: 'absent' }
  }))
  worker.controls.hangsOn = () => true
  const client = new ForeignSqliteReaderClient({
    workerFactory: worker.factory,
    log: () => {}
  })
  try {
    const query = { codexHomePath: home, sqliteHomeEnv: null, threadId }
    const blocked = client.readCodexGoneRunRollout(query)
    const queued = client.readCodexGoneRunRollout({ ...query, threadId: replacementId })
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(blocked).resolves.toEqual({ status: 'unavailable' })
    await expect(queued).resolves.toEqual({ status: 'unavailable' })
    worker.controls.hangsOn = () => false
    worker.controls.crashesOn = () => true
    await expect(client.readCodexGoneRunRollout(query)).resolves.toEqual({ status: 'unavailable' })
  } finally {
    client.dispose()
  }
})

it('closes a file that opens after the caller aborts without settling the turn', async () => {
  const { input, journal } = await runningRoot(hint)
  writeRollout(hint)
  const handle = await process
    .getBuiltinModule('node:fs/promises')
    .open(join(home, 'sessions', hint))
  const started = Promise.withResolvers<void>()
  const late = Promise.withResolvers<typeof handle>()
  const closed = Promise.withResolvers<void>()
  const close = handle.close.bind(handle)
  using _handle = vi.spyOn(handle, 'close').mockImplementation(async () => {
    await close()
    closed.resolve()
  })
  using _open = vi.spyOn(files, 'open').mockImplementationOnce(async () => {
    started.resolve()
    return late.promise
  })
  const controller = new AbortController()
  try {
    const recovery = catchUpCodexGoneRun({ ...input, signal: controller.signal })
    await started.promise
    controller.abort()
    await expect(recovery).resolves.toBe('incomplete')
    late.resolve(handle)
    await closed.promise
    expect(await journal.reads.usageLimitCut()).toBeNull()
  } finally {
    late.resolve(handle)
    await close()
  }
})
