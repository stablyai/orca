import { randomUUID, createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  chatMovePath,
  discardChatFile,
  readChatChunk,
  stageChatChunk
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import { withChatTransfer } from './chat-move-transfer'

it('cancelling after the last write but before the lock leaves neither computer a chat file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'move-'))
  try {
    const identity = {
      installationId: randomUUID(),
      targetInstallationId: randomUUID(),
      sessionId: 'old-chat',
      targetSessionId: randomUUID()
    }
    const source = join(root, identity.installationId)
    const target = join(root, identity.targetInstallationId)
    const bytes = Buffer.alloc(400000, 1)
    const file = {
      id: randomUUID(),
      byteLength: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex')
    }
    const abort = new AbortController()
    await mkdir(join(source, 'chat-moves'), { recursive: true })
    await writeFile(chatMovePath(source, file, 'out'), bytes)
    const run = withChatTransfer(
      async ({ step, installationId }, signal) => {
        signal.throwIfAborted()
        const dir = join(root, installationId)
        switch (step.action) {
          case 'hold':
            return { ok: true }
          case 'pack':
            return { file, proof: file.sha256 }
          case 'read':
            return readChatChunk(dir, step.file, step.offset)
          case 'stage': {
            const result = await stageChatChunk(dir, step.file, step.offset, step.data)
            if (result.size === bytes.length) {
              abort.abort(new Error('lost connection'))
            }
            return result
          }
          case 'release':
            for (const f of step.files) {
              await discardChatFile(dir, f)
            }
            return { ok: true }
          case 'prepare':
            throw new Error('unexpected workspace')
        }
      },
      identity,
      { from: null, to: null, project: null, repoId: null },
      abort.signal,
      async () => 'locked'
    )
    await expect(run).rejects.toThrow('lost connection')
    expect(await readdir(join(source, 'chat-moves'))).toEqual([])
    expect(await readdir(join(target, 'chat-moves'))).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
