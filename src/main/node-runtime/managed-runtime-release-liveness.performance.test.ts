// Perf contract for STA-16273: every startup checks the releases it keeps, and every open terminal
// records itself in each installed agent's release. Keeping them needs only which pids are alive,
// so their records' contents (process identities) must not be read, whatever their number.
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { runtimeReleasesUse } from './managed-runtime-release-liveness'
import { RELEASE_USERS_DIRECTORY } from './managed-runtime-release-users'

const reads = vi.hoisted(() => ({ records: 0 }))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return {
    ...fs,
    readFile: ((path: Parameters<typeof fs.readFile>[0], ...rest: never[]) => {
      if (String(path).includes('.orca-users')) {
        reads.records += 1
      }
      return fs.readFile(path, ...rest)
    }) as typeof fs.readFile
  }
})

let data: string | null = null

afterEach(async () => {
  if (data) {
    await rm(data, { recursive: true, force: true })
  }
})

it.each([9, 90])('keeps %i recorded releases without reading a record', async (count) => {
  data = await mkdtemp(join(tmpdir(), 'orca-release-liveness-'))
  const folders = Array.from({ length: count }, (_, index) => join(data!, String(index)))
  for (const folder of folders) {
    await mkdir(join(folder, RELEASE_USERS_DIRECTORY), { recursive: true })
    await writeFile(join(folder, RELEASE_USERS_DIRECTORY, String(process.pid)), 'clock-tick:1')
  }
  reads.records = 0

  expect(await runtimeReleasesUse(folders, { identity: false })).toEqual(folders.map(() => 'used'))
  expect(reads.records).toBe(0)
})
