import { mkdir, mkdtemp, open, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { appendAssets, receiveAssets } from './chat-move-assets'

const MB = 1024 * 1024
let state = ''

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(state, { recursive: true, force: true })
})

// PR #94911: an arriving file was read in one go and left the system to write it out at once, so the
// main process stood still and other chats' saves waited for the disk.
it('lets other work in between the pieces of an arriving file', async () => {
  state = await mkdtemp(join(tmpdir(), 'orca-chat-move-pieces-'))
  const id = '3f1c2b7a-5d4e-4c8f-9a6b-7e8d9c0b1a2f'
  const folder = join(state, 'agent-session-attachments', id)
  const move = join(state, 'incoming')
  const sent = Buffer.alloc(
    20 * MB,
    Uint8Array.from({ length: 251 }, (_, i) => i)
  )
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'image.png'), sent)
  await writeFile(move, 'rows')
  const refs = { uploads: new Set([id]), visuals: new Set<string>() }
  const file = await appendAssets(state, 'source', move, 'move', 4, refs)
  await rm(folder, { recursive: true })

  const probe = await open(move)
  const handle: FileHandle = Object.getPrototypeOf(probe)
  await probe.close()
  const { read, writeFile: write, sync } = handle
  let sinceTurn = 0
  let mostInOneTurn = 0
  let unsynced = 0
  let mostUnsynced = 0
  vi.spyOn(handle, 'read').mockImplementation(async function (this: FileHandle, ...args) {
    const result = await Reflect.apply(read, this, args)
    sinceTurn += result.bytesRead
    mostInOneTurn = Math.max(mostInOneTurn, sinceTurn)
    return result
  })
  vi.spyOn(handle, 'writeFile').mockImplementation(async function (this: FileHandle, ...args) {
    await Reflect.apply(write, this, args)
    const data = args[0]
    if (!Buffer.isBuffer(data)) {
      throw new TypeError('Expected an incoming file buffer')
    }
    unsynced += data.byteLength
    mostUnsynced = Math.max(mostUnsynced, unsynced)
  })
  vi.spyOn(handle, 'sync').mockImplementation(async function (this: FileHandle) {
    await Reflect.apply(sync, this, [])
    unsynced = 0
  })
  let arriving = true
  const otherWork = () => {
    sinceTurn = 0
    if (arriving) {
      setImmediate(otherWork)
    }
  }
  setImmediate(otherWork)
  const { files } = await receiveAssets(state, 'target', move, { ...file, id }).finally(() => {
    arriving = false
  })

  expect((await readFile(files[0].path)).equals(sent)).toBe(true)
  expect(mostInOneTurn).toBeGreaterThan(0)
  expect(mostInOneTurn).toBeLessThanOrEqual(MB)
  expect(mostUnsynced).toBeGreaterThan(0)
  expect(mostUnsynced).toBeLessThanOrEqual(8 * MB)
  expect(unsynced).toBe(0)
})
