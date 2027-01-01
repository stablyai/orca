import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { readTranscriptFileByteSize } from './structured-agent-session-fork-source-size'

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-fork-size-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

describe('readTranscriptFileByteSize', () => {
  it('returns the exact byte size of an existing transcript file asynchronously', async () => {
    const dir = await makeTempDir()
    const filePath = join(dir, 'conversation.jsonl')
    await writeFile(filePath, 'a'.repeat(4096), 'utf8')

    expect(await readTranscriptFileByteSize(filePath)).toBe(4096)
  })

  it('returns null without throwing when the file is missing or is a directory', async () => {
    const dir = await makeTempDir()

    expect(await readTranscriptFileByteSize(join(dir, 'missing.jsonl'))).toBeNull()
    expect(await readTranscriptFileByteSize(dir)).toBeNull()
  })

  it('returns null without throwing when the signal is already aborted', async () => {
    const dir = await makeTempDir()
    const filePath = join(dir, 'conversation.jsonl')
    await writeFile(filePath, 'hello', 'utf8')
    const controller = new AbortController()
    controller.abort()

    expect(await readTranscriptFileByteSize(filePath, controller.signal)).toBeNull()
  })
})
