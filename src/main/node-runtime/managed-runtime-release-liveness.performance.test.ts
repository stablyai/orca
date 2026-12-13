// Perf contract for STA-16273: every startup checks the releases it keeps, and every open terminal
// records itself in each installed agent's release. Keeping them needs only which pids are alive,
// so their records' contents (process identities) must not be read, whatever their number; nor for
// releases kept until reboot because they predate recording. A terminal checked in every agent's
// release has its identity read once. A record
// whose write fails must leave nothing behind, or a full disk grows each release's folder per launch.
import type * as FsPromises from 'node:fs/promises'
import type * as ReleaseUsers from './managed-runtime-release-users'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { runtimeReleasesUse } from './managed-runtime-release-liveness'
import { RUNTIME_RELEASE_RECEIPT } from './managed-runtime-release'
import { reclaimRuntimeReleases } from './managed-runtime-release-reclaim'
import { noteRuntimeReleaseUser, RELEASE_USERS_DIRECTORY } from './managed-runtime-release-users'

const reads = vi.hoisted(() => ({ records: 0, identities: 0, failStagedWrites: false }))

vi.mock('./managed-runtime-release-users', async (original) => {
  const users = await original<typeof ReleaseUsers>()
  return {
    ...users,
    processStartIdentity: (pid: number, like?: string) => {
      reads.identities += 1
      return users.processStartIdentity(pid, like)
    }
  }
})

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return {
    ...fs,
    // Liveness reads text only.
    readFile: async (path: string, encoding: BufferEncoding) => {
      if (path.includes('.orca-users')) {
        reads.records += 1
      }
      return fs.readFile(path, encoding)
    },
    // A write that fails after creating its file, as a full disk does.
    writeFile: async (path: string, text: string) => {
      await fs.writeFile(path, text)
      if (reads.failStagedWrites && path.includes('.staged-')) {
        throw new Error('ENOSPC')
      }
    }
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

it.each([9, 90])('leaves nothing in %i releases when record writes fail', async (count) => {
  data = await mkdtemp(join(tmpdir(), 'orca-release-liveness-'))
  const folders = Array.from({ length: count }, (_, index) =>
    join(data!, 'agent-runtimes', 'claude', String(index))
  )
  for (const folder of folders) {
    await mkdir(join(folder, 'bin'), { recursive: true })
    await writeFile(join(folder, RUNTIME_RELEASE_RECEIPT), '{}')
  }
  reads.failStagedWrites = true
  try {
    await noteRuntimeReleaseUser(
      folders.map((folder) => join(folder, 'bin')),
      process.pid
    )
  } finally {
    reads.failStagedWrites = false
  }

  for (const folder of folders) {
    expect(await readdir(join(folder, RELEASE_USERS_DIRECTORY))).toEqual([])
  }
})

it.each([9, 90])('keeps %i pre-recording releases without reading a record', async (count) => {
  data = await mkdtemp(join(tmpdir(), 'orca-release-liveness-'))
  const root = join(data, 'agent-runtimes', 'claude')
  const versions = ['current', ...Array.from({ length: count }, (_, index) => `old-${index}`)]
  for (const version of versions) {
    await mkdir(join(root, version, RELEASE_USERS_DIRECTORY), { recursive: true })
    await writeFile(join(root, version, RUNTIME_RELEASE_RECEIPT), '{}')
  }
  // The first run lists them all as present before recording began.
  expect(await reclaimRuntimeReleases(root, ['current'])).toEqual([])
  for (const version of versions) {
    await writeFile(
      join(root, version, RELEASE_USERS_DIRECTORY, String(process.pid)),
      'clock-tick:1'
    )
  }
  reads.records = 0

  expect(await reclaimRuntimeReleases(root, ['current'])).toEqual([])
  expect(reads.records).toBe(0)
  expect((await readdir(root)).filter((name) => !name.startsWith('.')).length).toBe(count + 1)
})

it.each([9, 90])('reads one live terminal identity once across %i releases', async (count) => {
  data = await mkdtemp(join(tmpdir(), 'orca-release-liveness-'))
  const folders = Array.from({ length: count }, (_, index) => join(data!, String(index)))
  for (const folder of folders) {
    await mkdir(join(folder, RELEASE_USERS_DIRECTORY), { recursive: true })
    await writeFile(join(folder, RELEASE_USERS_DIRECTORY, String(process.pid)), 'clock-tick:1')
  }
  reads.identities = 0

  await runtimeReleasesUse(folders.slice(0, count / 2), { identity: true })
  await runtimeReleasesUse(folders.slice(count / 2), { identity: true })
  expect(reads.identities).toBeLessThanOrEqual(1)
})
