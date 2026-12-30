import { randomUUID, createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  chatMovePath,
  clearLeftTransfers,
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
            await discardChatFile(dir, file)
            return { ok: true }
          case 'prepare':
            throw new Error('unexpected workspace')
        }
      },
      identity,
      { from: null, to: null, project: null, held: [], repoId: null },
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

it('the clean-up takes only old transfer files out of its own folder', async () => {
  const now = Date.UTC(2026, 0, 10)
  vi.useFakeTimers({ toFake: ['Date'], now })
  const root = await mkdtemp(join(tmpdir(), 'move-'))
  try {
    const folder = join(root, 'chat-moves')
    await mkdir(folder)
    const put = async (name: string, hours: number) => {
      await writeFile(join(folder, name), 'x')
      const at = now / 1000 + hours * 3600
      await utimes(join(folder, name), at, at)
    }
    const old = `out-${randomUUID()}`
    const kept = ['notes.txt', 'in-notes', `copy-${randomUUID()}`]
    for (const name of [...kept, old]) {
      await put(name, -2)
    }
    const recent = `in-${randomUUID()}`
    const future = `out-${randomUUID()}`
    await put(recent, 0)
    await put(future, 2)
    const strange = `in-${randomUUID()}`
    await mkdir(join(folder, strange))
    const left = [...kept, recent, future, strange].sort()

    const linked = join(root, 'elsewhere')
    await rename(folder, linked)
    await symlink(linked, folder, 'junction')
    await clearLeftTransfers(root)
    expect((await readdir(linked)).sort()).toEqual([...left, old].sort())

    await rm(folder)
    await rename(linked, folder)
    await clearLeftTransfers(root)
    expect((await readdir(folder)).sort()).toEqual(left)
  } finally {
    vi.useRealTimers()
    await rm(root, { recursive: true, force: true })
  }
})
