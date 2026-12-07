import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { readWorkerTranscript } from '../../runtime/orchestration/workers/transcripts/worker-transcript-read'
import { resolveSessionFilePath } from '../session-file-resolver'
import { nativeChatLineDecoderForAgent } from '../transcript-decoding/transcript-line-decoder-for-agent'
import { readNativeChatTranscript } from '../transcript-reader'
import { readZstdNativeChatTranscriptTailFile } from '../transcript-streaming/transcript-zstd-tail-reader'
import { ZstdTranscriptSizeLimitError } from '../transcript-streaming/transcript-zstd-decompression'
import {
  MAX_NATIVE_CHAT_TRANSCRIPT_RECORD_BYTES,
  readNativeChatTranscriptTail
} from '../transcript-tail-reader'
import { installCompressedTranscriptWatcher } from '../transcript-watching/compressed-transcript-watcher'
import {
  needsWslHostResolution,
  toHostReadableTranscriptPath
} from './host-readable-transcript-path'

const ID = '019b1234-5678-7abc-def0-123456789abc'
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-zst-'))
  dirs.push(dir)
  return dir
}
const z = (s: string) => zstdCompressSync(Buffer.from(s))
const touch = (p: string, iso: string) => utimesSync(p, new Date(iso), new Date(iso))
const ev = (ms: number, payload: Record<string, unknown>) =>
  JSON.stringify({ timestamp: new Date(ms).toISOString(), type: 'event_msg', payload })
const turn = (i: number) => {
  const ms = 1_796_558_401_000 + i * 2_000
  return `${ev(ms, { type: 'user_message', message: `q-${i}` })}\n${ev(ms + 500, { type: 'agent_message', turn_id: `t-${i}`, message: `a-${i}` })}\n${ev(ms + 900, { type: 'task_complete', turn_id: `t-${i}` })}`
}
const rollout = (n: number) => `${Array.from({ length: n }, (_, i) => turn(i)).join('\n')}\n`
const texts = (msgs: { blocks: { type: string; text?: string }[] }[]) =>
  msgs.map((m) => (m.blocks[0]?.type === 'text' ? (m.blocks[0].text ?? '') : ''))

describe('Codex compressed rollout reads and resolution', () => {
  it('decodes .jsonl.zst across worker read, tail paging, full read, trailing lines, and budget caps', async () => {
    const day = join(tempDir(), 'sessions', '2026', '12', '06')
    mkdirSync(day, { recursive: true })
    const plain = join(day, `rollout-2026-12-06T12-00-00-${ID}.jsonl`)
    writeFileSync(`${plain}.zst`, z(rollout(3)))

    const w = await readWorkerTranscript({
      agent: 'codex',
      sessionId: ID,
      transcriptPath: plain,
      limit: 10
    })
    expect(w.ok && [w.filePath, texts(w.messages), w.turn]).toEqual([
      `${plain}.zst`,
      ['q-0', 'a-0', 'q-1', 'a-1', 'q-2', 'a-2'],
      { state: 'completed', replyIndex: 5 }
    ])

    const tailOpts = {
      agent: 'codex' as const,
      sessionId: ID,
      transcriptPath: plain,
      sourceOrder: true
    }
    const p1 = await readNativeChatTranscriptTail({ ...tailOpts, limit: 2 })
    expect('messages' in p1 && p1.hasMore && texts(p1.messages)).toEqual(['q-2', 'a-2'])
    if ('messages' in p1) {
      const p2 = await readNativeChatTranscriptTail({
        ...tailOpts,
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
    const tailMsg = ev(1_796_558_430_000, { type: 'agent_message', turn_id: 'tx', message: 'tail' })
    writeFileSync(upper, z(`${rollout(1)}${tailMsg}`))
    const full = await readNativeChatTranscript('codex', ID, { transcriptPath: upper })
    expect('messages' in full && texts(full.messages)).toEqual(['q-0', 'a-0', 'tail'])

    const decode = nativeChatLineDecoderForAgent('codex')!
    const zstBase = {
      filePath: upper,
      limit: 10,
      decode,
      maxRecordBytes: MAX_NATIVE_CHAT_TRANSCRIPT_RECORD_BYTES
    }
    expect(texts((await readZstdNativeChatTranscriptTailFile(zstBase)).messages)).toEqual([
      'q-0',
      'a-0'
    ])
    await expect(
      readZstdNativeChatTranscriptTailFile({
        ...zstBase,
        filePath: `${plain}.zst`,
        maxDecompressedBytes: 256
      })
    ).rejects.toBeInstanceOf(ZstdTranscriptSizeLimitError)
  })

  it('prefers live plain rollouts across homes over frozen .zst copies', async () => {
    const root = tempDir()
    const legacy = join(root, 'codex-runtime-home', 'home', 'sessions')
    const account = join(root, 'codex-accounts', 'a1', 'home', 'sessions')
    mkdirSync(legacy, { recursive: true })
    mkdirSync(account, { recursive: true })
    const name = `rollout-2026-12-06T12-00-00-${ID}.jsonl`
    writeFileSync(join(legacy, `${name}.zst`), z(rollout(1)))
    touch(join(legacy, `${name}.zst`), '2026-12-05T00:00:00Z')
    writeFileSync(join(account, name), rollout(2))
    expect(
      await resolveSessionFilePath('codex', ID, {
        includeCompressedCodex: true,
        codexSessionsDirs: [legacy, account]
      })
    ).toBe(join(account, name))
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
    expect(await win('/C:/dev/r.jsonl')).toBe('C:/dev/r.jsonl')
    for (const prefix of ['\\\\?\\UNC\\', '\\\\.\\UNC\\']) {
      const ok = `${prefix}wsl.localhost\\Ubuntu\\home\\dev\\r.jsonl`
      expect(needsWslHostResolution(ok, 'win32')).toBe(true)
      expect(await win(ok, 'ubuntu', ['Ubuntu'])).toBe(
        '\\\\wsl.localhost\\Ubuntu\\home\\dev\\r.jsonl'
      )
      expect(
        await win(`${prefix}wsl.localhost\\Other\\home\\dev\\r.jsonl`, 'Ubuntu', [
          'Ubuntu',
          'Other'
        ])
      ).toBeNull()
    }
    expect(seen).toEqual([
      'C:/dev/r.jsonl',
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\r.jsonl',
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\r.jsonl'
    ])
  })

  it('re-snapshots a watched .jsonl.zst on in-place growth and deterministically switches twins', async () => {
    const root = tempDir()
    const plain = join(root, `r-${ID}.jsonl`)
    const zstPath = `${plain}.zst`
    writeFileSync(zstPath, z(rollout(1)))
    touch(zstPath, '2026-12-05T00:00:00Z')
    let checkTwin: (() => Promise<void>) | undefined
    let resolveNext!: (v: string[]) => void
    const arm = () => new Promise<string[]>((r) => (resolveNext = r))
    let next = arm()
    const sub = await installCompressedTranscriptWatcher(
      zstPath,
      nativeChatLineDecoderForAgent('codex')!,
      {
        agent: 'codex',
        sessionId: ID,
        initialLimit: 10,
        debounceMs: 0,
        reconciliationIntervalMs: 50,
        onInitialSnapshot: (m) => resolveNext(texts(m)),
        onReplace: (m) => resolveNext(texts(m)),
        onAppend: () => {}
      },
      undefined,
      { observeTwinCheck: (cb) => ((checkTwin = cb), () => {}) }
    )
    try {
      expect(await next).toEqual(['q-0', 'a-0'])
      next = arm()
      appendFileSync(zstPath, z(`${turn(1)}\n`))
      touch(zstPath, '2026-12-05T12:00:00Z')
      expect(await next).toEqual(['q-0', 'a-0', 'q-1', 'a-1'])
      for (const [target, body, iso, last] of [
        [plain, rollout(3), '2026-12-06T00:00:00Z', 'a-2'],
        [zstPath, z(rollout(4)), '2026-12-07T00:00:00Z', 'a-3']
      ] as const) {
        next = arm()
        writeFileSync(target, body)
        touch(target, iso)
        await checkTwin!()
        expect((await next).at(-1)).toBe(last)
      }
    } finally {
      sub?.unsubscribe()
    }
  })
})
