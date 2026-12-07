import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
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

describe('Codex compressed rollout reads and resolution', () => {
  it('decodes .jsonl.zst tail paging, invalidates cache on inode change, and caps size', async () => {
    const plain = join(mkDir(), `rollout-2026-12-06T12-00-00-${ID}.jsonl`)
    write(`${plain}.zst`, z(rollout(3)), '2026-12-05T00:00:00Z')
    const base = { agent: 'codex' as const, sessionId: ID, transcriptPath: plain }
    const p1 = await readNativeChatTranscriptTail({ ...base, sourceOrder: true, limit: 2 })
    expect('messages' in p1 && p1.hasMore && csv(p1.messages)).toBe('q-2,a-2')
    const off = 'messages' in p1 ? p1.beforeOffset : 0
    const p2 = await readNativeChatTranscriptTail({
      ...base,
      sourceOrder: true,
      limit: 4,
      beforeOffset: off
    })
    expect('messages' in p2 && !p2.hasMore && csv(p2.messages)).toBe('q-0,a-0,q-1,a-1')
    write(`${plain}.zst.tmp`, z(rollout(3, 'b')), '2026-12-05T00:00:00Z')
    fs.renameSync(`${plain}.zst.tmp`, `${plain}.zst`)
    const p3 = await readNativeChatTranscriptTail({ ...base, sourceOrder: true, limit: 2 })
    expect('messages' in p3 && csv(p3.messages)).toBe('q-2,b-2')
    const capped = readZstdNativeChatTranscriptTailFile(`${plain}.zst`, 10, decode, {
      maxDecompressedBytes: 256
    })
    await expect(capped).rejects.toThrow(ZstdTranscriptSizeLimitError)
  })

  it('prefers live plain rollouts across homes and normalizes Windows/WSL paths', async () => {
    const root = mkDir()
    const legacy = join(root, 'codex-runtime-home/home/sessions')
    const acct = join(root, 'codex-accounts/a1/home/sessions')
    ;[legacy, acct].forEach((d) => fs.mkdirSync(d, { recursive: true }))
    const name = `rollout-2026-12-06T12-00-00-${ID}.jsonl`
    write(join(legacy, `${name}.zst`), z(rollout(1)), '2026-12-05T00:00:00Z')
    write(join(acct, name), rollout(2))
    const opts = { includeCompressedCodex: true, codexSessionsDirs: [legacy, acct] }
    expect(await resolveSessionFilePath('codex', ID, opts)).toBe(join(acct, name))
    const win = (p: string, wslDistro?: string, runningDistros?: string[]) =>
      toHostReadableTranscriptPath(p, {
        platform: 'win32',
        pathExists: async () => true,
        wslDistro,
        wslSnapshot: runningDistros ? { runningDistros } : undefined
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
    const err = (c: string) => Object.assign(new Error(c), { code: c })
    guard.begin(v1)
    expect(guard.recordFailure(err('EMFILE'))).toBe(false)
    guard.begin(v1)
    expect(guard.recordFailure(err('ZSTD_error_prefix_unknown'))).toBe(true)
    expect([guard.shouldSkip(v1), guard.shouldSkip({ ...v1, ctimeMs: 2 })]).toEqual([true, false])
  })
})
