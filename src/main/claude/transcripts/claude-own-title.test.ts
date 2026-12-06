import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CLAUDE_OWN_TITLE_READ_BYTES,
  readClaudeOwnTitle,
  readLiveClaudeOwnTitle
} from './claude-own-title'

const dirs: string[] = []

async function tempFile(name: string, content: string | Buffer): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'claude-own-title-'))
  dirs.push(dir)
  const filePath = join(dir, name)
  await writeFile(filePath, content)
  return filePath
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('readClaudeOwnTitle', () => {
  it('picks the last valid ai-title from tail, falls back to head, and ignores custom-title', async () => {
    const tailWins = await tempFile(
      'tail.jsonl',
      [
        JSON.stringify({ type: 'ai-title', aiTitle: 'Earlier Title' }),
        JSON.stringify({ type: 'custom-title', customTitle: 'Ignored Custom' }),
        JSON.stringify({ type: 'ai-title', aiTitle: '  Latest\n  Claude   Title  ' }),
        JSON.stringify({ type: 'ai-title', aiTitle: '   ' })
      ].join('\n')
    )
    expect(await readClaudeOwnTitle(tailWins)).toBe('Latest Claude Title')

    const filler = `${JSON.stringify({ type: 'assistant', text: 'x'.repeat(2048) })}\n`.repeat(
      Math.ceil((CLAUDE_OWN_TITLE_READ_BYTES * 2) / 2080)
    )
    const headOnly = await tempFile(
      'head.jsonl',
      `${JSON.stringify({ type: 'ai-title', aiTitle: 'Head Window Title' })}\n${filler}`
    )
    expect(await readClaudeOwnTitle(headOnly)).toBe('Head Window Title')
  })

  it('returns null for missing, empty, directory, or garbled files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-own-title-empty-'))
    dirs.push(dir)
    expect(await readClaudeOwnTitle(join(dir, 'missing.jsonl'))).toBeNull()
    expect(await readClaudeOwnTitle(dir)).toBeNull()

    const empty = await tempFile('empty.jsonl', '')
    expect(await readClaudeOwnTitle(empty)).toBeNull()

    const garbled = await tempFile(
      'garbled.jsonl',
      Buffer.from('{"type":"ai-title","aiTitle":broken\n\x00\xff{"type":"user"}\n')
    )
    expect(await readClaudeOwnTitle(garbled)).toBeNull()
  })

  it('resolves live cwd and >200-char hashed buckets and refuses unsafe session ids', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'claude-own-title-live-'))
    dirs.push(configDir)
    const bucketDir = join(configDir, 'projects', '-workspace-my-repo')
    await mkdir(bucketDir, { recursive: true })
    await writeFile(
      join(bucketDir, 'sess-123.jsonl'),
      `${JSON.stringify({ type: 'ai-title', aiTitle: 'Live Session Title' })}\n`
    )
    const longCwd = `/${'segment/'.repeat(30)}repo`
    const hashedBucketDir = join(
      configDir,
      'projects',
      `${longCwd.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200)}-abc123`
    )
    await mkdir(hashedBucketDir, { recursive: true })
    await writeFile(
      join(hashedBucketDir, 'long-sess.jsonl'),
      `${JSON.stringify({ type: 'ai-title', aiTitle: 'Long Path Title' })}\n`
    )
    const sessions = new Map([
      [
        's1',
        {
          providerSessionId: 'sess-123',
          initialization: { claudeConfigDir: configDir, cwd: '/workspace/my-repo' }
        }
      ],
      [
        'long',
        {
          providerSessionId: 'long-sess',
          initialization: { claudeConfigDir: configDir, cwd: longCwd }
        }
      ],
      [
        'unsafe',
        {
          providerSessionId: '../escape',
          initialization: { claudeConfigDir: configDir, cwd: '/workspace/my-repo' }
        }
      ]
    ])
    expect(await readLiveClaudeOwnTitle(sessions, 's1')).toBe('Live Session Title')
    expect(await readLiveClaudeOwnTitle(sessions, 'long')).toBe('Long Path Title')
    expect(await readLiveClaudeOwnTitle(sessions, 'unsafe')).toBeNull()
    expect(await readLiveClaudeOwnTitle(sessions, 'missing')).toBeNull()
  })
})
