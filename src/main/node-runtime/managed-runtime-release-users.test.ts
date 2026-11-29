import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'

const data = await mkdtemp(join(tmpdir(), 'orca-release-users-'))
vi.mock('../orca-profiles/profile-storage-paths', () => ({ getProfileUserDataPath: () => data }))

const { reclaimRuntimeReleases } = await import('./managed-runtime-release')
const { noteRuntimeReleaseUser } = await import('./managed-runtime-release-users')

afterAll(() => rm(data, { recursive: true, force: true }))

it('reclaims only releases no live process recorded itself in', async () => {
  const root = join(data, 'agent-runtimes', 'claude')
  const versions = ['1.0.0', '2.0.0', '3.0.0', '4.0.0']
  for (const version of versions) {
    await mkdir(join(root, version, 'bin'), { recursive: true })
  }
  const exited = spawn(process.execPath, ['-e', ''])
  await once(exited, 'exit')

  // A live terminal still running 1.0.0, a terminal that has closed, and a pid now reused by a later process.
  await noteRuntimeReleaseUser([join(root, '1.0.0', 'bin')], process.pid)
  await noteRuntimeReleaseUser([join(root, '2.0.0', 'bin', 'claude')], exited.pid)
  vi.spyOn(Date, 'now').mockReturnValue(1)
  await noteRuntimeReleaseUser([join(root, '3.0.0', 'bin', 'claude')], process.pid)
  vi.restoreAllMocks()

  expect(await reclaimRuntimeReleases(root, ['4.0.0'])).toEqual([])
  expect(versions.filter((version) => existsSync(join(root, version)))).toEqual(['1.0.0', '4.0.0'])
})
