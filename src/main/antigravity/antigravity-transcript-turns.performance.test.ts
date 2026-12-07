// Perf contract (#59350): Antigravity transcript reconciliation
// parses each JSONL record once and reads appended turns from the committed byte offset instead of re-reading from byte 0.

import {
  appendFile,
  mkdtemp,
  open,
  rename,
  rm,
  stat,
  truncate,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReadOptions, ReadOptionsWithBuffer, ReadPosition } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import type * as SessionJsonObjectModule from '../ai-vault/parsing/session-json-object'
import {
  revalidateAntigravitySourceStamp,
  type AntigravityTranscriptSource
} from './antigravity-transcript-source-discovery'
import type { AntigravityTranscriptTurn } from './antigravity-transcript-turn-matching'
import {
  readAntigravityTranscriptTurns,
  type ReadAntigravityTranscriptResult
} from './antigravity-transcript-turns'

const parseCalls = vi.hoisted(() => ({ count: 0 }))
const readStats = vi.hoisted(() => ({ bytesRead: 0, failNextRead: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const open: typeof actual.open = async (path, ...rest) => {
    const handle = await actual.open(path, ...rest)
    const originalRead = handle.read.bind(handle)
    Object.defineProperty(handle, 'read', {
      configurable: true,
      writable: true,
      value: async (
        bufferOrOptions?: NodeJS.ArrayBufferView | ReadOptionsWithBuffer<NodeJS.ArrayBufferView>,
        offsetOrOptions?: number | ReadOptions | null,
        length?: number | null,
        position?: ReadPosition | null
      ) => {
        if (readStats.failNextRead) {
          readStats.failNextRead = false
          throw Object.assign(new Error('EIO: transient anchor read failure'), { code: 'EIO' })
        }
        if (!ArrayBuffer.isView(bufferOrOptions)) {
          const result = await originalRead(bufferOrOptions)
          readStats.bytesRead += result.bytesRead
          return result
        }
        const result =
          typeof offsetOrOptions === 'object' && offsetOrOptions !== null
            ? await originalRead(bufferOrOptions, offsetOrOptions)
            : await originalRead(bufferOrOptions, offsetOrOptions, length, position)
        readStats.bytesRead += result.bytesRead
        return result
      }
    })
    return handle
  }
  return { ...actual, open }
})

vi.mock('../ai-vault/parsing/session-json-object', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionJsonObjectModule>()
  return {
    ...actual,
    parseJsonObject: (...args: Parameters<typeof actual.parseJsonObject>) => {
      parseCalls.count++
      return actual.parseJsonObject(...args)
    }
  }
})

const NOW = 1_800_000_000_000
const SPLIT_PREFIX_PARSES = [0, 1, 2, 3, 4, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] as const
const dirs: string[] = []

afterEach(async () => {
  parseCalls.count = 0
  readStats.bytesRead = 0
  readStats.failNextRead = false
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-agy-turns-'))
  dirs.push(dir)
  return dir
}

const ts = (seconds: number) => new Date(NOW + seconds * 1000).toISOString()

const userLine = (stepIndex: number, text: string, seconds: number, rawContent?: string) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: ts(seconds),
    content: rawContent ?? `<USER_REQUEST>${text}</USER_REQUEST>`
  })

const replyLine = (stepIndex: number, text: string, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: ts(seconds),
    model: 'gemini-4-neon-high',
    content: text
  })

const thoughtToolLine = (stepIndex: number, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: ts(seconds),
    model: 'gemini-4-neon-high',
    thinking: '思考中: Inspecting multi-byte UTF-8 boundaries and tool calls 🚀',
    tool_calls: [{ name: 'read_file', arguments: { path: 'src/main/antigravity/turns.ts' } }]
  })

const genericToolLine = (stepIndex: number, seconds: number, payload = '中文 tool output 日本語') =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'MODEL',
    type: 'GENERIC',
    status: 'DONE',
    created_at: ts(seconds),
    content: payload
  })

const systemLine = (stepIndex: number, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'SYSTEM',
    type: 'SYSTEM_MESSAGE',
    status: 'DONE',
    created_at: ts(seconds),
    content: 'Checkpoint recorded.'
  })

async function buildSource(filePath: string): Promise<AntigravityTranscriptSource> {
  const source: AntigravityTranscriptSource = {
    files: [filePath],
    isFullTranscript: true,
    isTopPriority: true,
    stamp: '',
    cacheKey: filePath
  }
  const stamp = await revalidateAntigravitySourceStamp(source, new AbortController().signal)
  if (!stamp) {
    throw new Error(`Missing stamp for ${filePath}`)
  }
  return { ...source, stamp }
}

async function readTurns(filePath: string): Promise<ReadAntigravityTranscriptResult> {
  const controller = new AbortController()
  const source = await buildSource(filePath)
  return readAntigravityTranscriptTurns({
    source,
    signal: controller.signal,
    check: () => controller.signal.throwIfAborted(),
    yieldTurn: async () => {}
  })
}

function unwrapTurns(result: ReadAntigravityTranscriptResult): AntigravityTranscriptTurn[] {
  expect(result.ok).toBe(true)
  return result.ok ? result.turns : []
}

function expectSplitConversationTurns(result: ReadAntigravityTranscriptResult): void {
  const turns = unwrapTurns(result)
  expect(turns).toHaveLength(2)
  expect(turns[0]?.user?.fullText).toBe(
    '中文排查性能瓶颈 🚀 (revised)\nliteral </USER_REQUEST> tag'
  )
  expect(turns[0]?.user?.altFullText).toBe('中文排查性能瓶颈 🚀 (revised)\nliteral')
  expect(turns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
    '更新后的完整回复：已定位到全量重读与二次 JSON.parse。'
  ])
  expect(turns[1]?.user?.fullText).toBe('次のステップへ進む')
  expect(turns[1]?.assistants.map((assistant) => assistant.fullText)).toEqual([
    '第一段出力：日本語マルチバイト boundary ✅',
    '最終まとめ：全件一致。'
  ])
}

describe('readAntigravityTranscriptTurns', () => {
  it('parses each record once on cold read and parses only appended delta records across every CRLF and CJK line split', async () => {
    const dir = await makeTempDir()
    const rawRecords: string[] = [
      `${userLine(0, '中文排查性能瓶颈 🚀', 1, '<USER_REQUEST>中文排查性能瓶颈 🚀</USER_REQUEST>\n<ADDITIONAL_METADATA>os=mac</ADDITIONAL_METADATA>')}\r\n`,
      `${thoughtToolLine(1, 2)}\n`,
      `${genericToolLine(2, 3, 'stdout: 日本語テスト結果 UTF-8\r\n第二行')}\r\n`,
      `${replyLine(3, '初步回复：已定位到轮次读取。\n请确认。', 4)}\n`,
      '\r\n',
      // Repeated step_index overwrites an existing assistant reply inside the turn.
      `${replyLine(3, '更新后的完整回复：已定位到全量重读与二次 JSON.parse。', 5)}\r\n`,
      `${systemLine(4, 6)}\n`,
      `${userLine(5, '/compact', 7)}\n`,
      `${replyLine(6, 'Compacted summary should be dropped with its /compact turn.', 8)}\n`,
      `${userLine(7, '次のステップへ進む', 9)}\n`,
      `${thoughtToolLine(8, 10)}\r\n`,
      `${replyLine(9, '第一段出力：日本語マルチバイト boundary ✅', 11)}\n`,
      // Late update targeting earlier turn 0 triggers cross-turn copy-on-write replacement.
      `${userLine(0, '中文排查性能瓶颈 🚀 (revised)', 12, '<USER_REQUEST>中文排查性能瓶颈 🚀 (revised)\nliteral </USER_REQUEST> tag</USER_REQUEST>')}\n`,
      `${replyLine(10, '最終まとめ：全件一致。', 13)}\n`
    ]

    const coldPath = join(dir, 'cold-full.jsonl')
    await writeFile(coldPath, rawRecords.join(''), 'utf8')
    parseCalls.count = 0
    const cold = await readTurns(coldPath)
    expect(parseCalls.count).toBe(13)
    expectSplitConversationTurns(cold)

    for (let k = 0; k <= rawRecords.length; k++) {
      const filePath = join(dir, `split-${k}.jsonl`)
      await writeFile(filePath, rawRecords.slice(0, k).join(''), 'utf8')
      parseCalls.count = 0
      const first = await readTurns(filePath)
      expect(first.ok).toBe(true)
      const prefixParses = SPLIT_PREFIX_PARSES[k]!
      expect(parseCalls.count).toBe(prefixParses)

      await appendFile(filePath, rawRecords.slice(k).join(''), 'utf8')
      parseCalls.count = 0
      const second = await readTurns(filePath)
      expect(parseCalls.count).toBe(13 - prefixParses)
      expectSplitConversationTurns(second)
    }
  })

  it('reassembles multi-byte UTF-8 CJK characters across 64 KiB chunk boundaries and resumes after a mid-codepoint partial write', async () => {
    const dir = await makeTempDir()
    const cjkBlock = '漢字テスト🚀'.repeat(4000)
    const cjkPrompt = `Prompt near 64KiB ${cjkBlock}`
    const cjkReply = `Reply across chunks ${cjkBlock}`
    const records = [
      `${userLine(0, cjkPrompt, 1)}\n`,
      `${replyLine(1, cjkReply, 2)}\r\n`,
      `${userLine(2, 'Follow up 中文', 3)}\n`,
      `${replyLine(3, 'Done 日本語', 4)}\n`
    ]
    const bytes = Buffer.from(records.join(''), 'utf8')

    // Cut mid-write inside record 2 so the first read caches up to record 1 without advancing past the partial tail.
    const firstTwoEnd = Buffer.byteLength(records[0]! + records[1]!, 'utf8')
    const splitPoint = firstTwoEnd + 17
    const splitPath = join(dir, 'split-utf8.jsonl')
    await writeFile(splitPath, bytes.subarray(0, splitPoint))
    parseCalls.count = 0
    const midRead = await readTurns(splitPath)
    expect(midRead).toEqual({ ok: false, reason: 'malformed' })
    expect(parseCalls.count).toBe(3)

    await appendFile(splitPath, bytes.subarray(splitPoint))
    parseCalls.count = 0
    const completed = unwrapTurns(await readTurns(splitPath))
    expect(parseCalls.count).toBe(2)
    expect(completed).toHaveLength(2)
    expect(completed[0]?.user?.fullText).toBe(cjkPrompt)
    expect(completed[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([cjkReply])
    expect(completed[1]?.user?.fullText).toBe('Follow up 中文')
    expect(completed[1]?.assistants.map((assistant) => assistant.fullText)).toEqual(['Done 日本語'])
  })

  it('holds the checkpoint before unterminated valid or partial trailing writes and parses only the tail on resume', async () => {
    const dir = await makeTempDir()
    const prefix = `${userLine(0, 'First prompt 中文', 1)}\n${replyLine(1, 'First reply', 2)}\n`
    const unterminatedValid = userLine(2, 'Second prompt without newline', 3)
    const followUpReply = `\n${replyLine(3, 'Second reply 日本語', 4)}\n`

    const validTailPath = join(dir, 'unterminated-valid.jsonl')
    await writeFile(validTailPath, prefix + unterminatedValid, 'utf8')
    parseCalls.count = 0
    const validTailTurns = unwrapTurns(await readTurns(validTailPath))
    expect(parseCalls.count).toBe(3)
    expect(validTailTurns).toHaveLength(2)
    expect(validTailTurns[0]?.user?.fullText).toBe('First prompt 中文')
    expect(validTailTurns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'First reply'
    ])
    expect(validTailTurns[1]?.user?.fullText).toBe('Second prompt without newline')
    expect(validTailTurns[1]?.assistants.map((assistant) => assistant.fullText)).toEqual([])

    await appendFile(validTailPath, followUpReply, 'utf8')
    parseCalls.count = 0
    const completedValidTurns = unwrapTurns(await readTurns(validTailPath))
    expect(parseCalls.count).toBe(2)
    expect(completedValidTurns).toHaveLength(2)
    expect(completedValidTurns[0]?.user?.fullText).toBe('First prompt 中文')
    expect(completedValidTurns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'First reply'
    ])
    expect(completedValidTurns[1]?.user?.fullText).toBe('Second prompt without newline')
    expect(completedValidTurns[1]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Second reply 日本語'
    ])

    const partialPath = join(dir, 'unterminated-partial.jsonl')
    await writeFile(partialPath, prefix, 'utf8')
    parseCalls.count = 0
    const prefixTurns = unwrapTurns(await readTurns(partialPath))
    expect(parseCalls.count).toBe(2)
    expect(prefixTurns).toHaveLength(1)
    expect(prefixTurns[0]?.user?.fullText).toBe('First prompt 中文')
    expect(prefixTurns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'First reply'
    ])

    const partialLine = replyLine(3, 'Half-flushed 中文 response', 5)
    const split = Math.floor(partialLine.length / 2)
    await appendFile(
      partialPath,
      `${userLine(2, 'Second prompt', 4)}\n${partialLine.slice(0, split)}`,
      'utf8'
    )
    parseCalls.count = 0
    expect(await readTurns(partialPath)).toEqual({ ok: false, reason: 'malformed' })
    expect(parseCalls.count).toBe(6)

    await appendFile(partialPath, `${partialLine.slice(split)}\n`, 'utf8')
    parseCalls.count = 0
    const resumedPartialTurns = unwrapTurns(await readTurns(partialPath))
    expect(parseCalls.count).toBe(1)
    expect(resumedPartialTurns).toHaveLength(2)
    expect(resumedPartialTurns[0]?.user?.fullText).toBe('First prompt 中文')
    expect(resumedPartialTurns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'First reply'
    ])
    expect(resumedPartialTurns[1]?.user?.fullText).toBe('Second prompt')
    expect(resumedPartialTurns[1]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Half-flushed 中文 response'
    ])
  })

  it('falls back to a single-pass byte-0 read on truncation, equal-size rewrite, mid-file shift, head edit, atomic rename, and transient anchor read error', async () => {
    const dir = await makeTempDir()
    const padding = 'x'.repeat(512)
    const baseLines: string[] = []
    for (let i = 0; i < 30; i++) {
      baseLines.push(`${userLine(i * 2, `Turn ${i} prompt ${padding}`, i * 2 + 1)}\n`)
      baseLines.push(`${replyLine(i * 2 + 1, `Turn ${i} reply ${padding}`, i * 2 + 2)}\n`)
    }
    const baseText = baseLines.join('')

    // 1. Truncation to a shorter prefix.
    const truncatedPath = join(dir, 'truncated.jsonl')
    await writeFile(truncatedPath, baseText, 'utf8')
    parseCalls.count = 0
    const baselineForTruncate = unwrapTurns(await readTurns(truncatedPath))
    expect(parseCalls.count).toBe(60)
    expect(baselineForTruncate).toHaveLength(30)

    const truncatedText = baseLines.slice(0, 6).join('')
    await truncate(truncatedPath, Buffer.byteLength(truncatedText, 'utf8'))
    parseCalls.count = 0
    const truncatedTurns = unwrapTurns(await readTurns(truncatedPath))
    expect(parseCalls.count).toBe(6)
    expect(truncatedTurns).toHaveLength(3)
    expect(truncatedTurns[0]?.user?.fullText).toBe(`Turn 0 prompt ${padding}`)
    expect(truncatedTurns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Turn 0 reply ${padding}`
    ])
    expect(truncatedTurns[1]?.user?.fullText).toBe(`Turn 1 prompt ${padding}`)
    expect(truncatedTurns[1]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Turn 1 reply ${padding}`
    ])
    expect(truncatedTurns[2]?.user?.fullText).toBe(`Turn 2 prompt ${padding}`)
    expect(truncatedTurns[2]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Turn 2 reply ${padding}`
    ])

    // Seed a fresh target file for equal-size rewrite, mid-file shift, head edit, and atomic rename.
    const targetPath = join(dir, 'mutated.jsonl')
    await writeFile(targetPath, baseText, 'utf8')
    parseCalls.count = 0
    const baselineTurns = unwrapTurns(await readTurns(targetPath))
    expect(parseCalls.count).toBe(60)
    expect(baselineTurns).toHaveLength(30)
    expect(baselineTurns[0]?.user?.fullText).toBe(`Turn 0 prompt ${padding}`)
    expect(baselineTurns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Turn 0 reply ${padding}`
    ])
    expect(baselineTurns[29]?.user?.fullText).toBe(`Turn 29 prompt ${padding}`)
    expect(baselineTurns[29]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Turn 29 reply ${padding}`
    ])

    // 2. Equal-size in-place overwrite inside the middle of the file (between head and tail anchors).
    const midLineStart = baseText.indexOf('Turn 10 prompt')
    const handle = await open(targetPath, 'r+')
    try {
      await handle.write(Buffer.from('Turn 10 edited', 'utf8'), 0, 14, midLineStart)
    } finally {
      await handle.close()
    }
    const beforeStat = await stat(targetPath)
    const bumpedTime = new Date(beforeStat.mtimeMs + 1000)
    await utimes(targetPath, bumpedTime, bumpedTime)

    parseCalls.count = 0
    const midEditedTurns = unwrapTurns(await readTurns(targetPath))
    expect(parseCalls.count).toBe(60)
    expect(midEditedTurns).toHaveLength(30)
    expect(midEditedTurns[10]?.user?.fullText).toBe(`Turn 10 edited ${padding}`)
    expect(midEditedTurns[10]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Turn 10 reply ${padding}`
    ])

    // 3. Mid-file shift + file growth: preserve the first 4 KiB head anchor while shifting the old tail anchor and growing size.
    const editedMidText = `${baseText.slice(0, midLineStart)}Turn 10 edited${baseText.slice(midLineStart + 14)}`
    const shiftMarker = 'Turn 15 prompt'
    const shiftPos = editedMidText.indexOf(shiftMarker)
    const shiftedText = `${editedMidText.slice(0, shiftPos)}Turn 15 shifted prompt${editedMidText.slice(shiftPos + shiftMarker.length)}${userLine(60, 'Turn 30 prompt', 70)}\n${replyLine(61, 'Turn 30 reply', 71)}\n`
    await writeFile(targetPath, shiftedText, 'utf8')

    parseCalls.count = 0
    const shiftedTurns = unwrapTurns(await readTurns(targetPath))
    expect(parseCalls.count).toBe(62)
    expect(shiftedTurns).toHaveLength(31)
    expect(shiftedTurns[15]?.user?.fullText).toBe(`Turn 15 shifted prompt ${padding}`)
    expect(shiftedTurns[15]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Turn 15 reply ${padding}`
    ])
    expect(shiftedTurns[30]?.user?.fullText).toBe('Turn 30 prompt')
    expect(shiftedTurns[30]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Turn 30 reply'
    ])

    // 4. Head-anchor mutation coupled with file growth so size > lastSeenSize.
    const handleHead = await open(targetPath, 'r+')
    try {
      const pos = shiftedText.indexOf('Turn 0 prompt')
      await handleHead.write(Buffer.from('Turn 0 head!!', 'utf8'), 0, 13, pos)
    } finally {
      await handleHead.close()
    }
    await appendFile(
      targetPath,
      `${userLine(62, 'Turn 31 prompt', 72)}\n${replyLine(63, 'Turn 31 reply', 73)}\n`,
      'utf8'
    )

    parseCalls.count = 0
    const headEditedTurns = unwrapTurns(await readTurns(targetPath))
    expect(parseCalls.count).toBe(64)
    expect(headEditedTurns).toHaveLength(32)
    expect(headEditedTurns[0]?.user?.fullText).toBe(`Turn 0 head!! ${padding}`)
    expect(headEditedTurns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Turn 0 reply ${padding}`
    ])
    expect(headEditedTurns[31]?.user?.fullText).toBe('Turn 31 prompt')
    expect(headEditedTurns[31]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Turn 31 reply'
    ])

    // 5. Atomic rename replacement with new inode.
    const replacementPath = join(dir, 'replacement.tmp')
    const replacedText = `${userLine(0, 'Fresh after rename 中文', 1)}\n${replyLine(1, 'Fresh reply', 2)}\n`
    await writeFile(replacementPath, replacedText, 'utf8')
    await rename(replacementPath, targetPath)

    parseCalls.count = 0
    const renamedTurns = unwrapTurns(await readTurns(targetPath))
    expect(parseCalls.count).toBe(2)
    expect(renamedTurns).toHaveLength(1)
    expect(renamedTurns[0]?.user?.fullText).toBe('Fresh after rename 中文')
    expect(renamedTurns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Fresh reply'
    ])

    // 6. Transient anchor read error evicts the checkpoint and falls back to byte 0.
    await appendFile(
      targetPath,
      `${userLine(2, 'After transient anchor error', 3)}\n${replyLine(3, 'Recovered from byte 0', 4)}\n`,
      'utf8'
    )
    readStats.failNextRead = true
    parseCalls.count = 0
    const recoveredTurns = unwrapTurns(await readTurns(targetPath))
    expect(parseCalls.count).toBe(4)
    expect(recoveredTurns).toHaveLength(2)
    expect(recoveredTurns[1]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Recovered from byte 0'
    ])
  })

  it('parses N records once on a multi-chunk cold transcript and only delta records on append', async () => {
    const dir = await makeTempDir()
    const filePath = join(dir, 'large-single-parse.jsonl')
    const lines: string[] = []
    const promptPad = 'a'.repeat(250)
    const replyPad = 'b'.repeat(250)
    for (let i = 0; i < 400; i++) {
      lines.push(`${userLine(i * 2, `Turn ${i} 中文测试 ${promptPad}`, i * 2 + 1)}\n`)
      lines.push(`${replyLine(i * 2 + 1, `Reply ${i} 日本語出力 ${replyPad}`, i * 2 + 2)}\n`)
    }
    await writeFile(filePath, lines.join(''), 'utf8')

    parseCalls.count = 0
    readStats.bytesRead = 0
    const coldTurns = unwrapTurns(await readTurns(filePath))
    expect(parseCalls.count).toBe(800)
    expect(readStats.bytesRead).toBeGreaterThan(200 * 1024)
    expect(coldTurns).toHaveLength(400)
    expect(coldTurns[0]?.user?.fullText).toBe(`Turn 0 中文测试 ${promptPad}`)
    expect(coldTurns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Reply 0 日本語出力 ${replyPad}`
    ])
    expect(coldTurns[399]?.user?.fullText).toBe(`Turn 399 中文测试 ${promptPad}`)
    expect(coldTurns[399]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Reply 399 日本語出力 ${replyPad}`
    ])

    const deltaLines = [
      `${userLine(800, 'Appended turn 中文', 1000)}\n`,
      `${replyLine(801, 'Appended reply 日本語', 1001)}\n`
    ]
    await appendFile(filePath, deltaLines.join(''), 'utf8')

    parseCalls.count = 0
    readStats.bytesRead = 0
    const incrementalTurns = unwrapTurns(await readTurns(filePath))
    expect(parseCalls.count).toBe(2)
    expect(readStats.bytesRead).toBeGreaterThan(8 * 1024)
    expect(readStats.bytesRead).toBeLessThan(16 * 1024)
    expect(incrementalTurns).toHaveLength(401)
    expect(incrementalTurns[0]?.user?.fullText).toBe(`Turn 0 中文测试 ${promptPad}`)
    expect(incrementalTurns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Reply 0 日本語出力 ${replyPad}`
    ])
    expect(incrementalTurns[399]?.user?.fullText).toBe(`Turn 399 中文测试 ${promptPad}`)
    expect(incrementalTurns[399]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Reply 399 日本語出力 ${replyPad}`
    ])
    expect(incrementalTurns[400]?.user?.fullText).toBe('Appended turn 中文')
    expect(incrementalTurns[400]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Appended reply 日本語'
    ])

    // Mutating a returned finalized turn must not corrupt the cached checkpoint's assistants array.
    incrementalTurns[0]!.assistants.length = 0
    parseCalls.count = 0
    const afterCallerMutation = unwrapTurns(await readTurns(filePath))
    expect(parseCalls.count).toBe(0)
    expect(afterCallerMutation[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Reply 0 日本語出力 ${replyPad}`
    ])
  })

  it('bounds checkpoint admission by untruncated fullText and altFullText bytes while subtracting overwritten steps', async () => {
    const dir = await makeTempDir()
    const hugeChunk = 'x'.repeat(9 * 1024 * 1024)
    const hugeRaw = (tag: string) =>
      `<USER_REQUEST>${hugeChunk}</USER_REQUEST>\n${tag}\n</USER_REQUEST>`

    // Repeated step_index overwrites ~18 MiB of retained fullText+altFullText so total stays ~18 MiB < 32 MiB cap.
    const overwrittenPath = join(dir, 'overwritten-huge.jsonl')
    await writeFile(
      overwrittenPath,
      `${userLine(0, '', 1, hugeRaw('v1'))}\n${userLine(0, '', 2, hugeRaw('v2'))}\n`,
      'utf8'
    )
    parseCalls.count = 0
    const overwrittenBaseline = unwrapTurns(await readTurns(overwrittenPath))
    expect(parseCalls.count).toBe(2)
    expect(overwrittenBaseline).toHaveLength(1)

    await appendFile(overwrittenPath, `${replyLine(1, 'Cached reply', 3)}\n`, 'utf8')
    parseCalls.count = 0
    readStats.bytesRead = 0
    const overwrittenIncremental = unwrapTurns(await readTurns(overwrittenPath))
    expect(parseCalls.count).toBe(1)
    expect(readStats.bytesRead).toBeLessThan(16 * 1024)
    expect(overwrittenIncremental[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Cached reply'
    ])

    // Two distinct huge steps retain ~36 MiB of fullText+altFullText (> 32 MiB cap) while truncated body stays < 64 MiB.
    const uncachedPath = join(dir, 'uncached-huge.jsonl')
    await writeFile(
      uncachedPath,
      `${userLine(0, '', 1, hugeRaw('turn0'))}\n${userLine(1, '', 2, hugeRaw('turn1'))}\n`,
      'utf8'
    )
    parseCalls.count = 0
    const uncachedBaseline = unwrapTurns(await readTurns(uncachedPath))
    expect(parseCalls.count).toBe(2)
    expect(uncachedBaseline).toHaveLength(2)

    await appendFile(uncachedPath, `${replyLine(2, 'Uncached reply', 3)}\n`, 'utf8')
    parseCalls.count = 0
    readStats.bytesRead = 0
    const uncachedFallback = unwrapTurns(await readTurns(uncachedPath))
    expect(parseCalls.count).toBe(3)
    expect(readStats.bytesRead).toBeGreaterThan(18 * 1024 * 1024)
    expect(uncachedFallback[1]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Uncached reply'
    ])
  })

  it('rejects a stale source stamp before parsing any records and self-heals from byte 0 on incremental limit failure', async () => {
    const dir = await makeTempDir()
    const stalePath = join(dir, 'stale-stamp.jsonl')
    await writeFile(stalePath, `${userLine(0, 'Hello', 1)}\n${replyLine(1, 'World', 2)}\n`, 'utf8')

    const controller = new AbortController()
    const realSource = await buildSource(stalePath)
    parseCalls.count = 0
    const staleResult = await readAntigravityTranscriptTurns({
      source: { ...realSource, stamp: `${realSource.stamp}:stale` },
      signal: controller.signal,
      check: () => controller.signal.throwIfAborted(),
      yieldTurn: async () => {}
    })
    expect(staleResult).toEqual({ ok: false, reason: 'file-changed' })
    expect(parseCalls.count).toBe(0)

    // Build head (>4 KiB) + middle (turn + 99,898 blank lines) + tail (>4 KiB) so total rawLines is 99,980 <= 100,000.
    const headLines: string[] = []
    const headPad = 'h'.repeat(120)
    for (let i = 0; i < 20; i++) {
      headLines.push(`${userLine(i * 2, `Head prompt ${i} ${headPad}`, i * 2 + 1)}\n`)
      headLines.push(`${replyLine(i * 2 + 1, `Head reply ${i} ${headPad}`, i * 2 + 2)}\n`)
    }
    const headText = headLines.join('')

    const midTurnBefore = `${userLine(40, 'Mid prompt before edit', 200)}\n${replyLine(41, 'Mid reply before edit', 201)}\n`
    const midTextBefore = `${midTurnBefore}${'\n'.repeat(99_898)}`

    const tailLines: string[] = []
    const tailPad = 't'.repeat(120)
    for (let i = 0; i < 20; i++) {
      tailLines.push(`${userLine(42 + i * 2, `Tail prompt ${i} ${tailPad}`, 300 + i * 2)}\n`)
      tailLines.push(`${replyLine(43 + i * 2, `Tail reply ${i} ${tailPad}`, 301 + i * 2)}\n`)
    }
    const tailText = tailLines.join('')

    const healPath = join(dir, 'self-heal.jsonl')
    await writeFile(healPath, headText + midTextBefore + tailText, 'utf8')
    parseCalls.count = 0
    const cachedTurns = unwrapTurns(await readTurns(healPath))
    expect(parseCalls.count).toBe(82)
    expect(cachedTurns).toHaveLength(41)
    expect(cachedTurns[20]?.user?.fullText).toBe('Mid prompt before edit')
    expect(cachedTurns[20]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Mid reply before edit'
    ])

    // Replace the middle band with equal byte length preserving both 4 KiB head/tail anchors while changing middle turns and line count.
    const midTurnAfter = `${userLine(40, 'Mid prompt after edit', 210)}\n${replyLine(41, 'Mid reply after edit', 211)}\n`
    const padHeader = genericToolLine(41, 212, '')
    const overhead = Buffer.byteLength(`${midTurnAfter}${padHeader}\n`, 'utf8')
    const padContentLen = Buffer.byteLength(midTextBefore, 'utf8') - overhead
    const midTextAfter = `${midTurnAfter}${genericToolLine(41, 212, 'p'.repeat(padContentLen))}\n`

    const rw = await open(healPath, 'r+')
    try {
      await rw.write(
        Buffer.from(midTextAfter, 'utf8'),
        0,
        Buffer.byteLength(midTextAfter, 'utf8'),
        Buffer.byteLength(headText, 'utf8')
      )
    } finally {
      await rw.close()
    }

    // Append 30 lines so cached rawLines (99,980) + 21 exceeds 100,000, triggering incremental too-large and byte-0 self-healing retry.
    const extraLines: string[] = []
    for (let i = 0; i < 15; i++) {
      extraLines.push(`${userLine(82 + i * 2, `Extra prompt ${i}`, 500 + i * 2)}\n`)
      extraLines.push(`${replyLine(83 + i * 2, `Extra reply ${i}`, 501 + i * 2)}\n`)
    }
    await appendFile(healPath, extraLines.join(''), 'utf8')

    parseCalls.count = 0
    const healedTurns = unwrapTurns(await readTurns(healPath))
    expect(parseCalls.count).toBe(133)
    expect(healedTurns).toHaveLength(56)
    expect(healedTurns[0]?.user?.fullText).toBe(`Head prompt 0 ${headPad}`)
    expect(healedTurns[0]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Head reply 0 ${headPad}`
    ])
    expect(healedTurns[20]?.user?.fullText).toBe('Mid prompt after edit')
    expect(healedTurns[20]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Mid reply after edit'
    ])
    expect(healedTurns[40]?.user?.fullText).toBe(`Tail prompt 19 ${tailPad}`)
    expect(healedTurns[40]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      `Tail reply 19 ${tailPad}`
    ])
    expect(healedTurns[55]?.user?.fullText).toBe('Extra prompt 14')
    expect(healedTurns[55]?.assistants.map((assistant) => assistant.fullText)).toEqual([
      'Extra reply 14'
    ])
  })
})
