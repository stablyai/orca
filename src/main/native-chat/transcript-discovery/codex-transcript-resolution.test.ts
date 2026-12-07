import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readWorkerTranscript } from '../../runtime/orchestration/workers/transcripts/worker-transcript-read'
import { resolveSessionFilePath } from '../session-file-resolver'
import { nativeChatLineDecoderForAgent } from '../transcript-decoding/transcript-line-decoder-for-agent'
import { readNativeChatTranscript } from '../transcript-reader'
import * as zstdTailReader from '../transcript-streaming/transcript-zstd-tail-reader'
import { ZstdTranscriptSizeLimitError } from '../transcript-streaming/transcript-zstd-decompression'
import { readNativeChatTranscriptTail } from '../transcript-tail-reader'
import { installCompressedTranscriptWatcher } from '../transcript-watching/compressed-transcript-watcher'
import * as fileVersion from '../transcript-watching/transcript-file-version'
import { installTranscriptWatcher } from '../transcript-watching/transcript-watch-engine'
import {
  needsWslHostResolution,
  toHostReadableTranscriptPath
} from './host-readable-transcript-path'

const ID = '019b1234-5678-7abc-def0-123456789abc'
const decode = nativeChatLineDecoderForAgent('codex')!
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })))
const tempDir = () => (dirs.push(fs.mkdtempSync(join(tmpdir(), 'codex-zst-'))), dirs.at(-1)!)
const z = (s: string) => zstdCompressSync(Buffer.from(s))
const touch = (p: string, iso: string) => fs.utimesSync(p, new Date(iso), new Date(iso))
const write = (p: string, data: string | Buffer, iso?: string) => {
  fs.writeFileSync(p, data)
  if (iso) {
    touch(p, iso)
  }
}
const ev = (ms: number, payload: Record<string, unknown>) =>
  JSON.stringify({ timestamp: new Date(ms).toISOString(), type: 'event_msg', payload })
const turn = (i: number) => {
  const ms = 1_796_558_401_000 + i * 2_000
  return `${ev(ms, { type: 'user_message', message: `q-${i}` })}\n${ev(ms + 500, { type: 'agent_message', turn_id: `t-${i}`, message: `a-${i}` })}\n${ev(ms + 900, { type: 'task_complete', turn_id: `t-${i}` })}`
}
const rollout = (n: number) => `${Array.from({ length: n }, (_, i) => turn(i)).join('\n')}\n`
const texts = (msgs: { blocks: { type: string; text?: string }[] }[]) =>
  msgs.map((m) => (m.blocks[0]?.type === 'text' ? (m.blocks[0].text ?? '') : ''))
const createGate = <T>() => {
  let send!: (v: T) => void
  return { arm: () => new Promise<T>((r) => (send = r)), send: (v: T) => send(v) }
}
const watchBase = {
  agent: 'codex' as const,
  sessionId: ID,
  initialLimit: 10,
  debounceMs: 0,
  onAppend: () => {}
}

describe('Codex compressed rollout reads and resolution', () => {
  it('decodes .jsonl.zst across worker read, tail paging, full read, trailing lines, and budget caps', async () => {
    const day = join(tempDir(), 'sessions', '2026', '12', '06')
    fs.mkdirSync(day, { recursive: true })
    const plain = join(day, `rollout-2026-12-06T12-00-00-${ID}.jsonl`)
    write(`${plain}.zst`, z(rollout(3)))

    const base = { agent: 'codex' as const, sessionId: ID, transcriptPath: plain }
    const w = await readWorkerTranscript({ ...base, limit: 10 })
    expect(w.ok && [w.filePath, texts(w.messages), w.turn]).toEqual([
      `${plain}.zst`,
      ['q-0', 'a-0', 'q-1', 'a-1', 'q-2', 'a-2'],
      { state: 'completed', replyIndex: 5 }
    ])

    const tail = { ...base, sourceOrder: true }
    const p1 = await readNativeChatTranscriptTail({ ...tail, limit: 2 })
    expect('messages' in p1 && p1.hasMore && texts(p1.messages)).toEqual(['q-2', 'a-2'])
    if ('messages' in p1) {
      const p2 = await readNativeChatTranscriptTail({
        ...tail,
        limit: 4,
        beforeOffset: p1.beforeOffset
      })
      expect('messages' in p2 && !p2.hasMore && texts(p2.messages)).toEqual([
        'q-0',
        'a-0',
        'q-1',
        'a-1'
      ])
    }

    const upper = join(day, `r-${ID}.JSONL.ZST`)
    write(
      upper,
      z(
        `${rollout(1)}${ev(1_796_558_430_000, { type: 'agent_message', turn_id: 'tx', message: 'tail' })}`
      )
    )
    const full = await readNativeChatTranscript('codex', ID, { transcriptPath: upper })
    expect('messages' in full && texts(full.messages)).toEqual(['q-0', 'a-0', 'tail'])

    const readZst = zstdTailReader.readZstdNativeChatTranscriptTailFile
    expect(texts((await readZst(upper, 10, decode)).messages)).toEqual(['q-0', 'a-0'])
    await expect(
      readZst(`${plain}.zst`, 10, decode, { maxDecompressedBytes: 256 })
    ).rejects.toBeInstanceOf(ZstdTranscriptSizeLimitError)
  })

  it('prefers live plain rollouts across homes over frozen .zst copies', async () => {
    const root = tempDir()
    const [legacy, account] = ['codex-runtime-home', 'codex-accounts/a1'].map((p) =>
      join(root, p, 'home', 'sessions')
    )
    ;[legacy, account].forEach((d) => fs.mkdirSync(d, { recursive: true }))
    const name = `rollout-2026-12-06T12-00-00-${ID}.jsonl`
    write(join(legacy, `${name}.zst`), z(rollout(1)), '2026-12-05T00:00:00Z')
    write(join(account, name), rollout(2))
    const hit = await resolveSessionFilePath('codex', ID, {
      includeCompressedCodex: true,
      codexSessionsDirs: [legacy, account]
    })
    expect(hit).toBe(join(account, name))
  })

  it('normalizes Windows drive and verbatim/device WSL UNC paths and rejects foreign distros', async () => {
    const seen: string[] = []
    const win = (p: string, wslDistro?: string, runningDistros?: string[]) =>
      toHostReadableTranscriptPath(p, {
        platform: 'win32',
        pathExists: async (candidate) => (seen.push(candidate), true),
        ...(wslDistro ? { wslDistro } : {}),
        ...(runningDistros ? { wslSnapshot: { runningDistros } } : {})
      })
    const expectedUnc = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\r.jsonl'
    expect(await win('/C:/dev/r.jsonl')).toBe('C:/dev/r.jsonl')
    for (const prefix of ['\\\\?\\UNC\\', '\\\\.\\UNC\\']) {
      const u = (d: string) => `${prefix}wsl.localhost\\${d}\\home\\dev\\r.jsonl`
      expect(needsWslHostResolution(u('Ubuntu'), 'win32')).toBe(true)
      expect(await win(u('Ubuntu'), 'ubuntu', ['Ubuntu'])).toBe(expectedUnc)
      expect(await win(u('Other'), 'Ubuntu', ['Ubuntu', 'Other'])).toBeNull()
    }
    expect(seen).toEqual(['C:/dev/r.jsonl', expectedUnc, expectedUnc])
  })

  it('re-snapshots a watched .jsonl.zst on in-place growth and deterministically switches twins', async () => {
    const plain = join(tempDir(), `r-${ID}.jsonl`)
    const zstPath = `${plain}.zst`
    write(zstPath, z(rollout(1)), '2026-12-05T00:00:00Z')
    let checkTwin: (() => Promise<void>) | undefined
    const gate = createGate<string[]>()
    let next = gate.arm()
    const onSnap = (m: Parameters<typeof texts>[0]) => gate.send(texts(m))
    const sub = await installCompressedTranscriptWatcher(
      zstPath,
      decode,
      { ...watchBase, reconciliationIntervalMs: 50, onInitialSnapshot: onSnap, onReplace: onSnap },
      undefined,
      { observeTwinCheck: (cb) => ((checkTwin = cb), () => {}) }
    )
    try {
      expect(await next).toEqual(['q-0', 'a-0'])
      next = gate.arm()
      fs.appendFileSync(zstPath, z(`${turn(1)}\n`))
      touch(zstPath, '2026-12-05T12:00:00Z')
      expect(await next).toEqual(['q-0', 'a-0', 'q-1', 'a-1'])
      for (const [target, body, iso, last] of [
        [plain, rollout(3), '2026-12-06T00:00:00Z', 'a-2'],
        [zstPath, z(rollout(4)), '2026-12-07T00:00:00Z', 'a-3']
      ] as const) {
        next = gate.arm()
        write(target, body, iso)
        await checkTwin!()
        expect((await next).at(-1)).toBe(last)
      }
    } finally {
      sub?.unsubscribe()
    }
  })

  it('stops retrying deterministic compressed decode errors until the file changes', async () => {
    const zstPath = join(tempDir(), `bad-${ID}.jsonl.zst`)
    write(zstPath, 'not-a-valid-zstd-frame', '2026-12-05T00:00:00Z')
    const spy = vi.spyOn(zstdTailReader, 'readZstdNativeChatTranscriptTailFile')
    const versionSpy = vi.spyOn(fileVersion, 'readTranscriptFileVersion')
    const gate = createGate<{ msgs: string[]; err?: string }>()
    let next = gate.arm()
    const sub = await installTranscriptWatcher(zstPath, decode, {
      ...watchBase,
      reconciliationIntervalMs: 25,
      onInitialSnapshot: (m, _h, _b, err) => gate.send({ msgs: texts(m), err })
    })
    try {
      expect((await next).err).toBe('Transcript unavailable')
      await vi.waitFor(() => expect(versionSpy.mock.calls.length).toBeGreaterThanOrEqual(4))
      expect(spy).toHaveBeenCalledTimes(1)
      next = gate.arm()
      write(`${zstPath}.tmp`, z(rollout(1)), '2026-12-06T00:00:00Z')
      fs.renameSync(`${zstPath}.tmp`, zstPath)
      expect((await next).msgs).toEqual(['q-0', 'a-0'])
    } finally {
      sub?.unsubscribe()
      vi.restoreAllMocks()
    }
  })
})
