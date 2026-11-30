import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodeClaudeProjectPath } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import {
  CLAUDE_FORKED_TRANSCRIPT_LINE_MAX_BYTES,
  ClaudeForkedTranscriptCursor,
  locateClaudeForkedCommandTranscript
} from './claude-forked-command-transcript-file'

const SESSION = '5913d71f-9029-401e-884e-b83f97e21bf2'
const TASK = 'a5ae968a7e49ce6de'
let root: string
let bucket: string
const cwd = () => join(root, 'repo')
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-forked-file-'))
  bucket = join(root, 'projects', encodeClaudeProjectPath(cwd()))
  mkdirSync(join(bucket, SESSION, 'subagents'), { recursive: true })
  writeFileSync(join(bucket, `${SESSION}.jsonl`), '')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const locate = (taskId = TASK, sessionId = SESSION) =>
  locateClaudeForkedCommandTranscript(
    { projectsDir: join(root, 'projects'), cwd: cwd(), sessionId, taskId },
    { scan: true }
  )

async function readAll(cursor: ClaudeForkedTranscriptCursor, budget: number): Promise<string[]> {
  const lines: string[] = []
  for (;;) {
    const read = await cursor.read(budget, 32)
    if (!read) {
      throw new Error('cursor refused')
    }
    lines.push(...read.lines)
    if (!read.more) {
      return lines
    }
  }
}

describe('a forked command transcript on disk', () => {
  it('names only its own file beside the parent in the cwd bucket', async () => {
    expect(await locate()).toBe(join(bucket, SESSION, 'subagents', `agent-${TASK}.jsonl`))
    expect(await locate('../escape')).toBeNull()
    expect(await locate('a/b')).toBeNull()
    expect(await locate(TASK, 'missing-session')).toBeNull()

    // A long cwd's bucket carries Claude's cut name.
    const long = join(root, 'x'.repeat(240))
    const cut = join(root, 'projects', `${encodeClaudeProjectPath(long).slice(0, 200)}-1a2b3c`)
    mkdirSync(cut)
    writeFileSync(join(cut, `${SESSION}.jsonl`), '')
    const projectsDir = join(root, 'projects')
    const location = { projectsDir, cwd: long, sessionId: SESSION, taskId: TASK }
    expect(await locateClaudeForkedCommandTranscript(location, { scan: false })).toBeNull()
    expect(await locateClaudeForkedCommandTranscript(location, { scan: true })).toBe(
      join(cut, SESSION, 'subagents', `agent-${TASK}.jsonl`)
    )
  })

  it('reads complete lines across chunks, keeps a split character whole, and skips an overlong line', async () => {
    const path = (await locate())!
    writeFileSync(path, '{"b":"é漢字🙂"}\n{"c":')
    const cursor = (await ClaudeForkedTranscriptCursor.open(path))!
    // Seven-byte reads split every multibyte character at least once.
    expect(await readAll(cursor, 7)).toEqual(['{"b":"é漢字🙂"}'])
    expect(cursor.pendingTail).toBe(true)
    const big = `{"a":"${'x'.repeat(200_000)}"}`
    appendFileSync(
      path,
      `1}\n${'y'.repeat(CLAUDE_FORKED_TRANSCRIPT_LINE_MAX_BYTES + 1)}\n${big}\n{"d":2}\n`
    )
    expect(await readAll(cursor, 64 * 1024)).toEqual(['{"c":1}', big, '{"d":2}'])
    expect(cursor.pendingTail).toBe(false)
    cursor.close()
  })

  it('stops at a replaced or shrunk file and takes nothing from it', async () => {
    const path = (await locate())!
    writeFileSync(path, '{"a":1}\n')
    const replaced = (await ClaudeForkedTranscriptCursor.open(path))!
    writeFileSync(`${path}.next`, '{"foreign":1}\n')
    renameSync(`${path}.next`, path)
    expect(await replaced.read(1024, 32)).toBeNull()
    replaced.close()

    const shrunk = (await ClaudeForkedTranscriptCursor.open(path))!
    expect(await readAll(shrunk, 1024)).toEqual(['{"foreign":1}'])
    truncateSync(path, 2)
    expect(await shrunk.read(1024, 32)).toBeNull()
    shrunk.close()

    // Rewritten past its old size, with a partial line still held.
    writeFileSync(path, '{"kept":1}\n{"held":')
    const rewritten = (await ClaudeForkedTranscriptCursor.open(path))!
    expect(await readAll(rewritten, 1024)).toEqual(['{"kept":1}'])
    writeFileSync(path, '{"other":22222222}\n{"x":1}\n')
    expect(await rewritten.read(1024, 32)).toBeNull()
    rewritten.close()
  })

  it('opens no symlink, folder link or non-regular entry', async () => {
    const path = (await locate())!
    mkdirSync(path)
    expect(await ClaudeForkedTranscriptCursor.open(path)).toBeNull()
    rmSync(path, { recursive: true })
    if (process.platform === 'win32') {
      return
    }
    const outside = join(root, 'outside.jsonl')
    writeFileSync(outside, '{"a":1}\n')
    symlinkSync(outside, path)
    expect(await ClaudeForkedTranscriptCursor.open(path)).toBeNull()
    rmSync(path)
    const subagents = join(bucket, SESSION, 'subagents')
    rmSync(subagents, { recursive: true })
    mkdirSync(join(root, 'elsewhere'))
    writeFileSync(join(root, 'elsewhere', `agent-${TASK}.jsonl`), '{"a":1}\n')
    symlinkSync(join(root, 'elsewhere'), subagents)
    expect(await ClaudeForkedTranscriptCursor.open(path)).toBeNull()
  })
})
