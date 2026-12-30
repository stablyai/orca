import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, expect, it } from 'vitest'
import { DshSessionLogTail } from './dsh-session-log-tail'

let folder: string | undefined
afterEach(async () => {
  if (folder) {
    await rm(folder, { recursive: true, force: true })
  }
})

it('reads each record once when a read lands in the middle of a write', async () => {
  folder = await mkdtemp(join(tmpdir(), 'dsh-log-'))
  const path = join(folder, 'session.v4.jsonl.zstd')
  const tail = new DshSessionLogTail(async () => path)
  const read = () => tail.read(() => true)
  const second = zstdCompressSync('{"seq":2}\n{"seq":3}\n')

  await writeFile(path, zstdCompressSync('{"seq":1}\n'))
  expect(await read()).toEqual(['{"seq":1}'])
  await appendFile(path, second.subarray(0, -6))
  expect(await read()).toEqual([])
  await appendFile(path, second.subarray(-6))
  expect(await read()).toEqual(['{"seq":2}', '{"seq":3}'])
  expect(await read()).toEqual([])
})
