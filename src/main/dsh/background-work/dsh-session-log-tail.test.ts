import { appendFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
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

const frame = (...seqs: number[]) =>
  zstdCompressSync(seqs.map((seq) => `{"type":"a","seq":${seq},"time":${seq}}\n`).join(''))

it('reads each record once, whatever happens to the log', async () => {
  folder = await mkdtemp(join(tmpdir(), 'dsh-log-'))
  const path = join(folder, 'session.v4.jsonl.zstd')
  const tail = new DshSessionLogTail(async () => path, new AbortController().signal)
  const read = async () => {
    const seqs: number[] = []
    await tail.read(
      () => true,
      ({ seq }) => seqs.push(seq)
    )
    return seqs
  }

  await writeFile(path, frame(1))
  expect(await read()).toEqual([1])
  // A read lands in the middle of a write.
  const next = frame(2, 3)
  await appendFile(path, next.subarray(0, -6))
  const torn = await read()
  await appendFile(path, next.subarray(-6))
  expect([...torn, ...(await read())]).toEqual([2, 3])
  // Another log with the same past, then a shorter one, takes its place.
  await writeFile(`${path}.new`, Buffer.concat([frame(1, 2, 3), frame(4)]))
  await rename(`${path}.new`, path)
  expect(await read()).toEqual([4])
  await writeFile(path, frame(9))
  expect(await read()).toEqual([9])
  await rm(path)
  expect(await read()).toEqual([])
  await writeFile(path, frame(9, 10))
  expect(await read()).toEqual([10])
})
