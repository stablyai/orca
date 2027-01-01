import { mkdir, mkdtemp, open, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { appendAssets, receiveAssets } from './chat-move-assets'

const MB = 1024 * 1024
const id = '3f1c2b7a-5d4e-4c8f-9a6b-7e8d9c0b1a2f'

async function seed(state: string, size: number) {
  const folder = join(state, 'agent-session-attachments', id)
  const move = join(state, 'incoming')
  const sent = Buffer.alloc(
    size * MB,
    Uint8Array.from({ length: 251 }, (_, i) => i)
  )
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'image.png'), sent)
  await writeFile(move, 'rows')
  const refs = { uploads: new Set([id]), visuals: new Set<string>() }
  const file = await appendAssets(state, 'source', move, 'move', 4, refs)
  await rm(folder, { recursive: true })
  return { move, sent, file, receivedPath: '' }
}

// PR #94911: large reads and a single large write delayed other chats' saves.
it('bounds incoming asset reads and writes between disk flushes', async () => {
  const state = await mkdtemp(join(tmpdir(), 'orca-chat-move-pieces-'))
  const io = countIo()
  try {
    const probe = await open(join(state, 'probe'), 'w')
    const handle: FileHandle = Object.getPrototypeOf(probe)
    await probe.close()
    const { read, writeFile: write, sync } = handle
    await expectIoAtScale(
      (size) => seed(state, size),
      async (fixture) => {
        const { move, file } = fixture
        let largestRead = 0
        let unsynced = 0
        let mostUnsynced = 0
        // Each awaited read supplies one piece of work independently of event loop scheduling.
        const readSpy = vi.spyOn(handle, 'read').mockImplementation(
          io.wrap('fs', async function (this: FileHandle, ...args) {
            const result = await Reflect.apply(read, this, args)
            largestRead = Math.max(largestRead, result.bytesRead)
            return result
          })
        )
        const writeSpy = vi.spyOn(handle, 'writeFile').mockImplementation(
          io.wrap('fs', async function (this: FileHandle, ...args) {
            await Reflect.apply(write, this, args)
            const data = args[0]
            if (!Buffer.isBuffer(data)) {
              throw new TypeError('Expected an incoming file buffer')
            }
            unsynced += data.byteLength
            mostUnsynced = Math.max(mostUnsynced, unsynced)
          })
        )
        const syncSpy = vi.spyOn(handle, 'sync').mockImplementation(
          io.wrap('fs', async function (this: FileHandle) {
            await Reflect.apply(sync, this, [])
            unsynced = 0
          })
        )
        try {
          const { files } = await receiveAssets(state, 'target', move, { ...file, id })
          fixture.receivedPath = files[0].path
          expect(largestRead).toBe(256 * 1024)
          expect(mostUnsynced).toBeGreaterThan(0)
          expect(mostUnsynced).toBeLessThanOrEqual(8 * MB)
          expect(unsynced).toBe(0)
        } finally {
          syncSpy.mockRestore()
          writeSpy.mockRestore()
          readSpy.mockRestore()
        }
      },
      {
        n: 1,
        ceiling: (size) => ({ fs: size === 1 ? 35 : 216, rpc: 0, sql: 0 }),
        io,
        cleanup: async ({ receivedPath, sent }) => {
          if (receivedPath) {
            expect((await readFile(receivedPath)).equals(sent)).toBe(true)
          }
        }
      }
    )
  } finally {
    io.restore()
    await rm(state, { recursive: true, force: true })
  }
})
