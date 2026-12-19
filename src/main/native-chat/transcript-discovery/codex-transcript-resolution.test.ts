import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as foreignReads from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { resolveSessionFilePath } from '../session-file-resolver'
import { nativeChatLineDecoderForAgent } from '../transcript-decoding/transcript-line-decoder-for-agent'
import { readZstdNativeChatTranscriptTailFile } from '../transcript-streaming/transcript-zstd-tail-reader'
import { ZstdTranscriptSizeLimitError } from '../transcript-streaming/transcript-zstd-decompression'
import { readNativeChatTranscriptTail } from '../transcript-tail-reader'
import { installCompressedTranscriptWatcher } from '../transcript-watching/compressed-transcript-watcher'
import { createCompressedFailureGuard } from '../transcript-watching/transcript-file-version'
import { toHostReadableTranscriptPath } from './host-readable-transcript-path'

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

it('keeps older pages on the file that issued the cursor after a continuation is indexed', async () => {
  const root = join(fs.realpathSync(mkDir()), 'sessions')
  const stem = `2026/12/06/rollout-2026-12-06T12-00-00-${ID}`
  const suffix = `${stem}_019b1234-5678-7abc-def0-123456789abd.jsonl`
  fs.mkdirSync(join(root, '2026/12/06'), { recursive: true })
  const meta = `${JSON.stringify({ type: 'session_meta', payload: { id: ID } })}\n`
  write(join(root, `${stem}.jsonl`), meta + rollout(3, 'a'))
  const index = vi
    .spyOn(foreignReads, 'readCodexGoneRunRolloutFromWorker')
    .mockResolvedValue({ status: 'absent' })
  const tail = async (
    limit: number,
    cursor: { beforeOffset?: number; beforeSource?: string } = {}
  ) => {
    const page = await readNativeChatTranscriptTail({
      agent: 'codex',
      sessionId: ID,
      codexSessionsDirs: [root],
      sourceOrder: true,
      limit,
      ...cursor
    })
    if ('error' in page) {
      throw new Error(page.error)
    }
    return page
  }
  try {
    const first = await tail(2)
    expect(csv(first.messages)).toBe('q-2,a-2')

    write(join(root, suffix), meta + rollout(3, 'b'))
    index.mockResolvedValue({ status: 'found', suffix })
    const older = await tail(4, {
      beforeOffset: first.beforeOffset,
      beforeSource: first.messages[0].transcriptSource
    })
    expect(csv(older.messages)).toBe('q-0,a-0,q-1,a-1')

    const fresh = await tail(2)
    expect(csv(fresh.messages)).toBe('q-2,b-2')
    // Equal offsets prove the cursor alone cannot tell the two files apart.
    expect(fresh.beforeOffset).toBe(first.beforeOffset)
    index.mockResolvedValue({ status: 'absent' })
    await expect(
      tail(4, {
        beforeOffset: fresh.beforeOffset,
        beforeSource: fresh.messages[0].transcriptSource
      })
    ).rejects.toThrow()
  } finally {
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

  it('watches .jsonl.zst for growth, append-only delivery, twin switch, and failure guard', async () => {
    const plain = join(mkDir(), `r-${ID}.jsonl`)
    const zst = `${plain}.zst`
    write(zst, z(rollout(1)), '2026-12-05T00:00:00Z')
    let checkTwin!: () => Promise<void>
    let send!: (v: string) => void
    const arm = () => new Promise<string>((r) => (send = r))
    let next = arm()
    const obs = { observeTwinCheck: (cb: () => Promise<void>) => ((checkTwin = cb), () => {}) }
    const onAppend = (m: Parameters<typeof csv>[0]) => send(csv(m))
    const args = { agent: 'codex' as const, sessionId: ID, debounceMs: 0, onAppend }
    const sub = await installCompressedTranscriptWatcher(zst, decode, args, undefined, obs)
    try {
      expect(await next).toBe('q-0,a-0')
      next = arm()
      fs.appendFileSync(zst, z(turn(1)))
      fs.utimesSync(zst, new Date('2026-12-05T12:00:00Z'), new Date('2026-12-05T12:00:00Z'))
      expect(await next).toBe('q-0,a-0,q-1,a-1')
      next = arm()
      write(plain, rollout(3), '2026-12-06T00:00:00Z')
      await checkTwin()
      expect((await next).endsWith('a-2')).toBe(true)
    } finally {
      sub?.unsubscribe()
    }
    const guard = createCompressedFailureGuard(zst)
    const v1 = { identity: '1:1', size: 10, mtimeMs: 1, ctimeMs: 1 }
    const fail = (c: string) => (
      guard.begin(v1),
      guard.recordFailure(Object.assign(new Error(c), { code: c }))
    )
    expect([fail('EMFILE'), fail('ZSTD_error_prefix_unknown')]).toEqual([false, true])
    expect([guard.shouldSkip(v1), guard.shouldSkip({ ...v1, ctimeMs: 2 })]).toEqual([true, false])
  })
})
