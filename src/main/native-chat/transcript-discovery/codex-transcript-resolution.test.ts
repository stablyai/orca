import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForeignSqliteReaderClient } from '../../foreign-sqlite-readers/foreign-sqlite-reader-client'
import { handleForeignSqliteReaderRequest } from '../../foreign-sqlite-readers/foreign-sqlite-reader-dispatch'
import type { ForeignSqliteReaderRequest } from '../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import * as foreignReads from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { resolveSessionFilePath } from '../session-file-resolver'
import { nativeChatLineDecoderForAgent } from '../transcript-decoding/transcript-line-decoder-for-agent'
import { readZstdNativeChatTranscriptTailFile } from '../transcript-streaming/transcript-zstd-tail-reader'
import { ZstdTranscriptSizeLimitError } from '../transcript-streaming/transcript-zstd-decompression'
import { readNativeChatTranscriptTail } from '../transcript-tail-reader'
import { subscribeNativeChatTranscript } from '../transcript-watch'
import { toHostReadableTranscriptPath } from './host-readable-transcript-path'
import * as hostLookup from './session-file-host-lookup'

const ID = '019b1234-5678-7abc-def0-123456789abc'
const decode = nativeChatLineDecoderForAgent('codex')!
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })))
const mkDir = () => (dirs.push(fs.mkdtempSync(join(tmpdir(), 'codex-zst-'))), dirs.at(-1)!)
const z = (s: string) => zstdCompressSync(Buffer.from(s))
const write = (p: string, d: string | Buffer, iso?: string) => (
  fs.writeFileSync(p, d),
  iso && fs.utimesSync(p, new Date(iso), new Date(iso))
)
const ev = (ms: number, p: Record<string, unknown>) =>
  JSON.stringify({ timestamp: new Date(ms).toISOString(), type: 'event_msg', payload: p })
const turn = (i: number, tag = 'a', t = 1_796_558_401_000 + i * 2_000) =>
  `${ev(t, { type: 'user_message', message: `q-${i}` })}\n${ev(t + 500, { type: 'agent_message', turn_id: `t-${i}`, message: `${tag}-${i}` })}\n`
const rollout = (n: number, tag = 'a') => Array.from({ length: n }, (_, i) => turn(i, tag)).join('')
const csv = (msgs: { blocks: { type: string; text?: string }[] }[]) =>
  msgs.map((m) => (m.blocks[0]?.type === 'text' ? (m.blocks[0].text ?? '') : '')).join(',')

it('keeps gone-run recovery available while transcript discovery stalls', async () => {
  const home = fs.realpathSync(mkDir())
  const stalledHome = join(home, 'stalled')
  const worker = inProcessWorker<ForeignSqliteReaderRequest>(handleForeignSqliteReaderRequest)
  worker.controls.hangsOn = (request) =>
    request.kind === 'codexGoneRunRollout' && request.codexHomePath === stalledHome
  const client = new ForeignSqliteReaderClient({ workerFactory: worker.factory, log: () => {} })
  const query = { sqliteHomeEnv: null, threadId: ID }
  const stalled = client.readCodexGoneRunRollout(
    { ...query, codexHomePath: stalledHome },
    'discovery'
  )
  try {
    await expect(
      client.readCodexGoneRunRollout({ ...query, codexHomePath: join(home, 'missing') })
    ).resolves.toEqual({ status: 'absent' })
  } finally {
    client.dispose()
  }
  await expect(stalled).resolves.toEqual({ status: 'unavailable' })
})

it('validates the thread ID past 64 KiB in an indexed Codex continuation', async () => {
  const root = join(fs.realpathSync(mkDir()), 'sessions')
  const stem = `2026/12/06/rollout-2026-12-06T12-00-00-${ID}`
  const suffix = `${stem}_019b1234-5678-7abc-def0-123456789abd.jsonl`
  const original = join(root, `${stem}.jsonl`)
  const continuation = join(root, suffix)
  fs.mkdirSync(join(root, '2026/12/06'), { recursive: true })
  const meta = (id: string) => `${JSON.stringify({ type: 'session_meta', payload: { id } })}\n`
  write(original, meta(ID) + turn(0))
  const largeMeta = (id: string) =>
    `${JSON.stringify({ type: 'session_meta', payload: { base_instructions: { text: 'x'.repeat(70_000) }, id } })}\n`
  write(continuation, largeMeta(ID) + turn(1))
  const index = vi
    .spyOn(foreignReads, 'readCodexGoneRunRolloutFromWorker')
    .mockResolvedValue({ status: 'found', suffix })
  const lookup = () =>
    resolveSessionFilePath('codex', ID, {
      codexSessionsDirs: [root],
      includeCompressedCodex: true,
      followCodexContinuation: true
    })
  try {
    expect(await lookup()).toBe(continuation)
    expect(index).toHaveBeenCalledWith(
      expect.any(String),
      process.env.CODEX_SQLITE_HOME?.trim() || null,
      ID,
      'discovery'
    )
    // A single-file account transfer cannot reconstruct a continuation without its prefix.
    expect(
      await resolveSessionFilePath('codex', ID, {
        codexSessionsDirs: [root],
        includeCompressedCodex: true
      })
    ).toBe(original)
    expect(await resolveSessionFilePath('codex', ID, { codexSessionsDirs: [root] })).toBe(original)
    write(continuation, largeMeta('another-thread') + turn(1))
    expect(await lookup()).toBe(original)
    write(continuation, largeMeta(ID), '2026-12-05T00:00:00Z')
    write(`${continuation}.zst`, z(largeMeta(ID)), '2026-12-06T00:00:00Z')
    const secondary = join(mkDir(), 'sessions')
    fs.mkdirSync(join(secondary, '2026/12/06'), { recursive: true })
    write(join(secondary, `${stem}.jsonl`), meta(ID))
    expect(
      await resolveSessionFilePath('codex', ID, {
        codexSessionsDirs: [root, secondary],
        includeCompressedCodex: true,
        followCodexContinuation: true
      })
    ).toBe(original)
  } finally {
    index.mockRestore()
  }
})

it.each(['plain', 'home', 'store'])('pages Codex continuations (%s)', async (link) => {
  const home = fs.realpathSync(mkDir())
  const alias = join(mkDir(), 'home')
  if (link === 'home') {
    fs.symlinkSync(home, alias, 'junction')
  }
  const root = join(link === 'home' ? alias : home, 'sessions')
  if (link === 'store') {
    fs.symlinkSync(fs.realpathSync(mkDir()), root, 'junction')
  }
  const stem = `2026/12/06/rollout-2026-12-06T12-00-00-${ID}`
  const [second, third] = ['d', 'e'].map((end) => `019b1234-5678-7abc-def0-123456789ab${end}`)
  const original = join(root, `${stem}.jsonl`)
  fs.mkdirSync(join(root, '2026/12/06'), { recursive: true })
  const meta = (base?: { thread_id: string; end_byte_offset: number }) =>
    `${JSON.stringify({ type: 'session_meta', payload: { id: ID, history_base: base } })}\n`
  const prefix = meta() + rollout(3, 'a')
  write(original, prefix)
  const index = vi
    .spyOn(foreignReads, 'readCodexGoneRunRolloutFromWorker')
    .mockResolvedValue({ status: 'absent' })
  const tail = async (
    limit: number,
    request: {
      beforeOffset?: number
      beforeSource?: string
      followCodexContinuation?: boolean
    } = {}
  ) => {
    const page = await readNativeChatTranscriptTail({
      agent: 'codex',
      sessionId: ID,
      codexSessionsDirs: [root],
      sourceOrder: true,
      followCodexContinuation: true,
      limit,
      ...request
    })
    if ('error' in page) {
      throw new Error(page.error)
    }
    return page
  }
  const before = (page: Awaited<ReturnType<typeof tail>>) => ({
    beforeOffset: page.beforeOffset,
    beforeSource: page.messages[0].transcriptSource
  })
  const expectAscending = (messages: { transcriptOrder?: number }[]) => {
    const orders = messages.map((message) => message.transcriptOrder!)
    expect(orders).toEqual([...new Set(orders)].sort((a, b) => a - b))
  }
  try {
    const first = await tail(2)
    expect(csv(first.messages)).toBe('q-2,a-2')

    const suffix = `${stem}_${second}.jsonl`
    const secondFile =
      meta({ thread_id: ID, end_byte_offset: Buffer.byteLength(prefix) }) + rollout(1, 'b')
    write(join(root, suffix), secondFile)
    // Written past the cut, so it is not part of the continued thread.
    fs.appendFileSync(original, turn(9, 'late'))
    index.mockResolvedValue({ status: 'found', suffix })

    expect(csv((await tail(4, before(first))).messages)).toBe('q-0,a-0,q-1,a-1')
    const offsetOnly = await tail(4, { beforeOffset: first.beforeOffset })
    expect(csv(offsetOnly.messages)).toBe('q-0,a-0,q-1,a-1')
    const legacy = await tail(2, { followCodexContinuation: false })
    expect(csv(legacy.messages)).toBe('q-9,late-9')

    const tip = await tail(2)
    expect([csv(tip.messages), tip.hasMore]).toEqual(['q-0,b-0', true])
    const joined = await tail(4)
    expect([csv(joined.messages), joined.hasMore]).toEqual(['q-2,a-2,q-0,b-0', true])
    expectAscending(joined.messages)

    // The index loses the continuation: its cursors and pinned rereads still reach it.
    index.mockResolvedValue({ status: 'absent' })
    const rest = await tail(5, before(joined))
    expect([csv(rest.messages), rest.hasMore]).toEqual(['q-0,a-0,q-1,a-1', false])
    expectAscending([...rest.messages, ...joined.messages])
    expect(csv((await tail(5, before(tip))).messages)).toBe('a-0,q-1,a-1,q-2,a-2')
    const pinned = await tail(2, { beforeSource: joined.messages[0].transcriptSource })
    expect(csv(pinned.messages)).toBe('q-0,b-0')

    const thirdSuffix = `${stem}_${third}.jsonl`
    const thirdBase = { thread_id: second, end_byte_offset: Buffer.byteLength(secondFile) }
    write(join(root, thirdSuffix), meta(thirdBase) + rollout(1, 'c'))
    index.mockResolvedValue({ status: 'found', suffix: thirdSuffix })
    const all = await tail(6)
    expect(csv(all.messages)).toBe('q-2,a-2,q-0,b-0,q-0,c-0')
    expectAscending(all.messages)
    expect(csv((await tail(4, before(all))).messages)).toBe('q-0,a-0,q-1,a-1')

    await expect(tail(4, { ...before(joined), beforeSource: 'unissued' })).rejects.toThrow()
  } finally {
    index.mockRestore()
  }
})

it('opens a watch with the history its continuation follows and still tails the continuation', async () => {
  const root = join(fs.realpathSync(mkDir()), 'sessions')
  fs.symlinkSync(fs.realpathSync(mkDir()), root, 'junction')
  const stem = `2026/12/06/rollout-2026-12-06T12-00-00-${ID}`
  const suffix = `${stem}_019b1234-5678-7abc-def0-123456789abd.jsonl`
  fs.mkdirSync(join(root, '2026/12/06'), { recursive: true })
  const meta = (base?: { thread_id: string; end_byte_offset: number }) =>
    `${JSON.stringify({ type: 'session_meta', payload: { id: ID, history_base: base } })}\n`
  const prefix = meta() + rollout(2, 'a')
  write(join(root, `${stem}.jsonl`), prefix)
  // Just rolled over: the continuation has no turn of its own yet.
  write(join(root, suffix), meta({ thread_id: ID, end_byte_offset: Buffer.byteLength(prefix) }))
  const index = vi
    .spyOn(foreignReads, 'readCodexGoneRunRolloutFromWorker')
    .mockResolvedValue({ status: 'found', suffix })
  const snapshot = Promise.withResolvers<[string, boolean]>()
  const appended = Promise.withResolvers<string>()
  const subscription = await subscribeNativeChatTranscript({
    agent: 'codex',
    sessionId: ID,
    codexSessionsDirs: [root],
    followCodexContinuation: true,
    sourceOrder: true,
    initialLimit: 2,
    debounceMs: 0,
    onInitialSnapshot: (messages, hasMore) => snapshot.resolve([csv(messages), hasMore]),
    onAppend: (messages) => messages.length > 0 && appended.resolve(csv(messages))
  })
  try {
    expect(await snapshot.promise).toEqual(['q-1,a-1', true])
    fs.appendFileSync(join(root, suffix), turn(5, 'b'))
    expect(await appended.promise).toBe('q-5,b-5')
  } finally {
    subscription.unsubscribe()
    index.mockRestore()
  }
})

it('opens a full watch window without resolving history and holds appends behind a slow top-up', async () => {
  const root = join(fs.realpathSync(mkDir()), 'sessions')
  const stem = `2026/12/06/rollout-2026-12-06T12-00-00-${ID}`
  const suffix = `${stem}_019b1234-5678-7abc-def0-123456789abd.jsonl`
  fs.mkdirSync(join(root, '2026/12/06'), { recursive: true })
  const meta = (base?: { thread_id: string; end_byte_offset: number }) =>
    `${JSON.stringify({ type: 'session_meta', payload: { id: ID, history_base: base } })}\n`
  const prefix = meta() + rollout(2, 'a')
  write(join(root, `${stem}.jsonl`), prefix)
  const base = { thread_id: ID, end_byte_offset: Buffer.byteLength(prefix) }
  write(join(root, suffix), meta(base) + rollout(2, 'b'))
  const index = vi
    .spyOn(foreignReads, 'readCodexGoneRunRolloutFromWorker')
    .mockResolvedValue({ status: 'found', suffix })
  let historyRequested = false
  const historyReleased = Promise.withResolvers<void>()
  const findFile = hostLookup.findHostSessionFile
  const lookup = vi
    .spyOn(hostLookup, 'findHostSessionFile')
    .mockImplementation(async (agent, dir, sessionId, options) => {
      if (options.codexFileMatch) {
        historyRequested = true
        await historyReleased.promise
      }
      return findFile(agent, dir, sessionId, options)
    })
  const open = (initialLimit: number, frames: string[]) =>
    subscribeNativeChatTranscript({
      agent: 'codex',
      sessionId: ID,
      codexSessionsDirs: [root],
      followCodexContinuation: true,
      sourceOrder: true,
      initialLimit,
      debounceMs: 0,
      onInitialSnapshot: (messages, hasMore) => frames.push(`${csv(messages)}|${hasMore}`),
      onAppend: (messages) => messages.length > 0 && frames.push(csv(messages))
    })
  const opening: ReturnType<typeof open>[] = []
  // Five waits fit inside the 30s test timeout, so a failure still reaches the cleanup.
  const until = (check: () => void) => vi.waitFor(check, 5_000)
  try {
    const full: string[] = []
    opening.push(open(2, full))
    await until(() => expect(full).toEqual(['q-1,b-1|true']))
    expect(historyRequested).toBe(false)

    const underfilled: string[] = []
    opening.push(open(6, underfilled))
    await until(() => expect(historyRequested).toBe(true))
    fs.appendFileSync(join(root, suffix), turn(5, 'b'))
    // The already-open watch delivers this append, so the held one had its chance to.
    await until(() => expect(full).toEqual(['q-1,b-1|true', 'q-5,b-5']))
    expect(underfilled).toEqual([])
    historyReleased.resolve()
    await until(() => expect(underfilled).toEqual(['q-1,a-1,q-0,b-0,q-1,b-1|true', 'q-5,b-5']))

    // The continuation now holds exactly six messages: no history rows fit, but older ones exist.
    const exactFit: string[] = []
    opening.push(open(6, exactFit))
    await until(() => expect(exactFit).toEqual(['q-0,b-0,q-1,b-1,q-5,b-5|true']))
  } finally {
    historyReleased.resolve()
    for (const result of await Promise.allSettled(opening)) {
      if (result.status === 'fulfilled') {
        result.value.unsubscribe()
      }
    }
    lookup.mockRestore()
    index.mockRestore()
  }
})

describe('Codex compressed rollout reads and resolution', () => {
  it('decodes .jsonl.zst tail paging, invalidates cache on inode change, and caps size', async () => {
    const plain = join(mkDir(), `rollout-2026-12-06T12-00-00-${ID}.jsonl`)
    write(`${plain}.zst`, z(rollout(3)), '2026-12-05T00:00:00Z')
    const base = {
      agent: 'codex' as const,
      sessionId: ID,
      transcriptPath: plain,
      sourceOrder: true
    }
    const tail = (limit: number, beforeOffset?: number) =>
      readNativeChatTranscriptTail({ ...base, limit, beforeOffset })
    const p1 = await tail(2)
    expect('messages' in p1 && p1.hasMore && csv(p1.messages)).toBe('q-2,a-2')
    const p2 = await tail(4, 'messages' in p1 ? p1.beforeOffset : 0)
    expect('messages' in p2 && !p2.hasMore && csv(p2.messages)).toBe('q-0,a-0,q-1,a-1')
    write(`${plain}.zst.tmp`, z(rollout(3, 'b')), '2026-12-05T00:00:00Z')
    fs.renameSync(`${plain}.zst.tmp`, `${plain}.zst`)
    const p3 = await tail(2)
    expect('messages' in p3 && csv(p3.messages)).toBe('q-2,b-2')
    const cap = readZstdNativeChatTranscriptTailFile(`${plain}.zst`, 10, decode, {
      maxDecompressedBytes: 256
    })
    await expect(cap).rejects.toThrow(ZstdTranscriptSizeLimitError)
  })

  it('prefers live plain rollouts across homes and normalizes Windows/WSL paths', async () => {
    const root = mkDir()
    const legacy = join(root, 'codex-runtime-home/home/sessions')
    const primary = join(root, 'codex-primary/sessions')
    const acct = join(root, 'codex-accounts/a1/home/sessions')
    ;[legacy, primary, acct].forEach((d) => fs.mkdirSync(d, { recursive: true }))
    const name = `rollout-2026-12-06T12-00-00-${ID}.jsonl`
    write(join(legacy, `${name}.zst`), z(rollout(1)), '2026-12-05T00:00:00Z')
    write(join(primary, name), rollout(1), '2026-12-05T00:00:00Z')
    write(join(primary, `${name}.zst`), z(rollout(1)), '2026-12-06T00:00:00Z')
    write(join(acct, name), rollout(2))
    const resolve = (codexSessionsDirs: string[]) =>
      resolveSessionFilePath('codex', ID, { includeCompressedCodex: true, codexSessionsDirs })
    expect(await resolve([legacy, primary, acct])).toBe(join(acct, name))
    expect(await resolve([primary])).toBe(join(primary, `${name}.zst`))
    const win = (p: string, wslDistro?: string, runningDistros?: string[]) =>
      toHostReadableTranscriptPath(p, {
        platform: 'win32',
        pathExists: async () => true,
        wslDistro,
        ...(runningDistros ? { wslSnapshot: { runningDistros } } : {})
      })
    const unc = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\r.jsonl'
    const u = (d: string) => `\\\\?\\UNC\\wsl.localhost\\${d}\\home\\dev\\r.jsonl`
    expect(await win('/C:/dev/r.jsonl')).toBe('C:/dev/r.jsonl')
    expect(await win(u('Ubuntu'), 'ubuntu', ['Ubuntu'])).toBe(unc)
    expect(await win(u('Other'), 'Ubuntu', ['Ubuntu', 'Other'])).toBeNull()
  })
})
