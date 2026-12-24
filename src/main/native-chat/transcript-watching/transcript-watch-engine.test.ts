import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { nativeChatLineDecoderForAgent } from '../transcript-tail-reader'
import { installTranscriptWatcher } from './transcript-watch-engine'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const line = (record: Record<string, unknown>): string => JSON.stringify(record)

describe('installTranscriptWatcher snapshot decoding', () => {
  it('falls back to a reverse decoder when no snapshot factory is supplied', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-watch-fallback-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'events.jsonl')
    await writeFile(
      filePath,
      [
        line({
          type: 'user.message',
          id: 'u-1',
          timestamp: '2026-11-27T21:36:45.000Z',
          data: { content: 'Fix the build' }
        }),
        line({
          type: 'assistant.message',
          id: 'a-1',
          timestamp: '2026-11-27T21:36:46.000Z',
          data: { content: 'Build fixed by pinning the dependency.' }
        }),
        line({
          type: 'session.task_complete',
          id: 'tc-1',
          timestamp: '2026-11-27T21:36:48.000Z',
          data: { summary: 'Build fixed by pinning the dependency.' }
        }),
        ''
      ].join('\n')
    )
    const forwardDecode = nativeChatLineDecoderForAgent('copilot')!
    let resolveSnapshot: (messages: NativeChatMessage[]) => void = () => {}
    const snapshot = new Promise<NativeChatMessage[]>((resolve) => {
      resolveSnapshot = resolve
    })
    const subscription = await installTranscriptWatcher(filePath, forwardDecode, {
      agent: 'copilot',
      sessionId: 'sess-1',
      filePath,
      initialLimit: 10,
      onAppend: vi.fn(),
      onInitialSnapshot: (messages) => resolveSnapshot(messages)
    })
    try {
      const messages = await Promise.race([
        snapshot,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('timed out waiting for snapshot')), 10_000)
        )
      ])
      expect(messages.map((message) => message.role)).toEqual(['user', 'assistant'])
      expect(messages[1].id).toContain(':a-1')
    } finally {
      subscription?.unsubscribe()
    }
  })
})
