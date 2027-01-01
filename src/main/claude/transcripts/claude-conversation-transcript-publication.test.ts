import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { durableWriteTempPath } from '../../filesystem/durable-file-write'
import { publishClaudeConversationTranscript } from './claude-conversation-transcript-publication'

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-claude-copy-pub-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

describe('publishClaudeConversationTranscript', () => {
  it('aborts mid-stream, stops iterating promptly, deletes the .tmp file, and publishes no destination', async () => {
    const dir = await makeTempDir()
    const tempPath = durableWriteTempPath(join(dir, 'conversation.jsonl'))
    const destination = join(dir, 'copied.jsonl')
    const controller = new AbortController()
    let yielded = 0

    async function* entries() {
      for (let index = 0; index < 200; index += 1) {
        yielded += 1
        yield { type: 'assistant', uuid: `entry-${index}`, text: 'x'.repeat(256) }
        if (index === 2) {
          controller.abort()
        }
      }
    }

    await expect(
      publishClaudeConversationTranscript(tempPath, destination, entries(), controller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(yielded).toBeLessThan(10)
    expect(await readdir(dir)).toEqual([])
  })

  it('closes the handle and deletes the .tmp file when entry streaming fails mid-copy', async () => {
    const dir = await makeTempDir()
    const tempPath = durableWriteTempPath(join(dir, 'conversation.jsonl'))
    const destination = join(dir, 'copied.jsonl')

    async function* failingEntries() {
      yield { type: 'user', uuid: 'entry-1' }
      yield { type: 'assistant', uuid: 'entry-2' }
      throw new Error('simulated read failure mid-copy')
    }

    await expect(
      publishClaudeConversationTranscript(tempPath, destination, failingEntries())
    ).rejects.toThrow('simulated read failure mid-copy')

    expect(await readdir(dir)).toEqual([])
  })

  it('rejects immediately without creating a .tmp file when already aborted', async () => {
    const dir = await makeTempDir()
    const tempPath = durableWriteTempPath(join(dir, 'conversation.jsonl'))
    const destination = join(dir, 'copied.jsonl')
    const controller = new AbortController()
    controller.abort()

    await expect(
      publishClaudeConversationTranscript(
        tempPath,
        destination,
        [{ type: 'user', uuid: 'entry-1' }],
        controller.signal
      )
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(await readdir(dir)).toEqual([])
  })

  it('atomically publishes the JSONL transcript and leaves no .tmp files on success', async () => {
    const dir = await makeTempDir()
    const tempPath = durableWriteTempPath(join(dir, 'conversation.jsonl'))
    const destination = join(dir, 'copied.jsonl')

    await publishClaudeConversationTranscript(tempPath, destination, [
      { type: 'user', uuid: 'u1', content: 'hello' },
      { type: 'assistant', uuid: 'a1', content: 'world' }
    ])

    expect(await readdir(dir)).toEqual(['copied.jsonl'])
    expect(await readFile(destination, 'utf8')).toBe(
      '{"type":"user","uuid":"u1","content":"hello"}\n{"type":"assistant","uuid":"a1","content":"world"}\n'
    )
  })
})
