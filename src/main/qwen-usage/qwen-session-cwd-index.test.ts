import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildQwenSessionCwdIndex,
  getQwenSessionCwdIndexParseCountForTests,
  resetQwenSessionCwdIndexCacheForTests
} from './qwen-session-cwd-index'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-qwen-cwd-index-')))
  resetQwenSessionCwdIndexCacheForTests()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('buildQwenSessionCwdIndex', () => {
  it('keeps indexing project chats when usage_record.jsonl is unreadable', async () => {
    const qwenHome = join(root, 'qwen-home')
    const chatsDir = join(qwenHome, 'projects', 'app', 'chats')
    mkdirSync(chatsDir, { recursive: true })
    // Directory where a file is expected: readJsonl would throw EISDIR without the guard.
    mkdirSync(join(qwenHome, 'usage_record.jsonl'))
    writeFileSync(
      join(chatsDir, 'sess-ok.jsonl'),
      `${JSON.stringify({ cwd: join(root, 'repo') })}\n`,
      'utf8'
    )

    const index = await buildQwenSessionCwdIndex([qwenHome])
    expect(index.cwdBySession.get('sess-ok')).toBe(join(root, 'repo'))
  })

  it('skips full history re-parse when attribution sources are unchanged', async () => {
    const qwenHome = join(root, 'qwen-home')
    const chatsDir = join(qwenHome, 'projects', 'app', 'chats')
    mkdirSync(chatsDir, { recursive: true })
    // usage_record plus a chat head so the fingerprint covers both source kinds.
    writeFileSync(
      join(qwenHome, 'usage_record.jsonl'),
      `${JSON.stringify({ sessionId: 'sess-1', project: join(root, 'repo') })}\n`.repeat(40),
      'utf8'
    )
    writeFileSync(
      join(chatsDir, 'sess-2.jsonl'),
      `${JSON.stringify({ cwd: join(root, 'other') })}\n`,
      'utf8'
    )

    const first = await buildQwenSessionCwdIndex([qwenHome])
    expect(first.cwdBySession.get('sess-1')).toBe(join(root, 'repo'))
    expect(first.cwdBySession.get('sess-2')).toBe(join(root, 'other'))
    expect(getQwenSessionCwdIndexParseCountForTests()).toBe(1)

    const second = await buildQwenSessionCwdIndex([qwenHome])
    // Cache hit: same Map instance and no second full parse of history.
    expect(second.cwdBySession).toBe(first.cwdBySession)
    expect(second.fingerprint).toBe(first.fingerprint)
    expect(getQwenSessionCwdIndexParseCountForTests()).toBe(1)
  })
})
