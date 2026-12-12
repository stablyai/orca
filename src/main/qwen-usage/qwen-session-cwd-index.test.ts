import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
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

  it('notices an atomic same-length replacement that kept the mtime', async () => {
    const qwenHome = join(root, 'qwen-home')
    mkdirSync(qwenHome, { recursive: true })
    const usageRecord = join(qwenHome, 'usage_record.jsonl')
    const writeRecord = (path: string, cwd: string) => {
      writeFileSync(path, `${JSON.stringify({ sessionId: 's', cwd })}\n`)
      utimesSync(path, 1_750_000_000, 1_750_000_000)
    }
    writeRecord(usageRecord, '/repo/a')
    expect((await buildQwenSessionCwdIndex([qwenHome])).cwdBySession.get('s')).toBe('/repo/a')

    const replacement = join(root, 'replacement.jsonl')
    writeRecord(replacement, '/repo/b')
    renameSync(replacement, usageRecord)
    expect((await buildQwenSessionCwdIndex([qwenHome])).cwdBySession.get('s')).toBe('/repo/b')
  })

  it('keeps last-root-wins order in the memo key', async () => {
    const homes = ['first', 'second'].map((name) => {
      const home = join(root, name)
      mkdirSync(home, { recursive: true })
      writeFileSync(
        join(home, 'usage_record.jsonl'),
        `${JSON.stringify({ sessionId: 's', cwd: `/repo/${name}` })}\n`
      )
      return home
    })
    expect((await buildQwenSessionCwdIndex(homes)).cwdBySession.get('s')).toBe('/repo/second')
    const reversed = await buildQwenSessionCwdIndex(homes.toReversed())
    expect(reversed.cwdBySession.get('s')).toBe('/repo/first')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'rereads hints that were unreadable on the previous build',
    async () => {
      const qwenHome = join(root, 'qwen-home')
      mkdirSync(qwenHome, { recursive: true })
      const usageRecord = join(qwenHome, 'usage_record.jsonl')
      writeFileSync(usageRecord, `${JSON.stringify({ sessionId: 's', cwd: '/repo/c' })}\n`)
      chmodSync(usageRecord, 0o000)
      try {
        expect((await buildQwenSessionCwdIndex([qwenHome])).cwdBySession.has('s')).toBe(false)
      } finally {
        chmodSync(usageRecord, 0o644)
      }
      expect((await buildQwenSessionCwdIndex([qwenHome])).cwdBySession.get('s')).toBe('/repo/c')
    }
  )
})
