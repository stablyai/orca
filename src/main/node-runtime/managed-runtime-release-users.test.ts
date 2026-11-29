import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { reclaimRuntimeReleases, RUNTIME_RELEASE_RECEIPT } from './managed-runtime-release'
import { noteRuntimeReleaseUser } from './managed-runtime-release-users'

let data: string | null = null

afterEach(async () => {
  vi.restoreAllMocks()
  if (data) {
    await rm(data, { recursive: true, force: true })
  }
})

it('reclaims only releases no live process recorded itself in', async () => {
  data = await mkdtemp(join(tmpdir(), 'orca-release-users-'))
  const root = join(data, 'agent-runtimes', 'claude')
  const versions = ['0.5.0', '1.0.0', '2.0.0', '3.0.0', '4.0.0', '5.0.0']
  for (const version of versions) {
    await mkdir(join(root, version, 'bin'), { recursive: true })
    await writeFile(join(root, version, RUNTIME_RELEASE_RECEIPT), '{}')
  }
  const exited = spawn(process.execPath, ['-e', ''])
  await once(exited, 'exit')

  // A live terminal on 1.0.0, a closed one on 2.0.0, and on 3.0.0 a pid now reused by a later process.
  await noteRuntimeReleaseUser([join(root, '1.0.0', 'bin')], process.pid)
  await noteRuntimeReleaseUser([join(root, '2.0.0', 'bin', 'claude')], exited.pid)
  vi.spyOn(Date, 'now').mockReturnValue(1)
  await noteRuntimeReleaseUser([join(root, '3.0.0', 'bin', 'claude')], process.pid)
  vi.restoreAllMocks()

  // Launch keeps only 5.0.0; 4.0.0, never recorded, may hold terminals opened before recording.
  expect(await reclaimRuntimeReleases(root, ['5.0.0'])).toEqual([])
  expect(versions.filter((version) => existsSync(join(root, version)))).toEqual([
    '1.0.0',
    '4.0.0',
    '5.0.0'
  ])
})
