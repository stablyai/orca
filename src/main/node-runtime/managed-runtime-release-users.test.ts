import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { reclaimRuntimeReleases, RUNTIME_RELEASE_RECEIPT } from './managed-runtime-release'
import { noteRuntimeReleaseUser } from './managed-runtime-release-users'

let data: string | null = null

afterEach(async () => {
  if (data) {
    await rm(data, { recursive: true, force: true })
  }
})

it('reclaims only releases no live process recorded itself in', async () => {
  data = await mkdtemp(join(tmpdir(), 'orca-release-users-'))
  const root = join(data, 'agent-runtimes', 'claude')
  // Orca began recording just now; 4.0.0 was published an hour before, so an older Orca's
  // terminals may still run it until the machine restarts.
  await mkdir(root, { recursive: true })
  // ast-grep-ignore: test-no-wall-clock -- compared with the real machine start time, which must precede it
  const since = Date.now() - 1000
  await writeFile(join(data, 'agent-runtimes', '.release-users-since'), String(since))
  const versions = ['0.5.0', '1.0.0', '2.0.0', '3.0.0', '4.0.0', '5.0.0']
  for (const version of versions) {
    await mkdir(join(root, version, 'bin'), { recursive: true })
    await writeFile(join(root, version, RUNTIME_RELEASE_RECEIPT), '{}')
  }
  const hourAgo = since / 1000 - 3600
  await utimes(join(root, '4.0.0', RUNTIME_RELEASE_RECEIPT), hourAgo, hourAgo)
  const exited = spawn(process.execPath, ['-e', ''])
  await once(exited, 'exit')

  // A live terminal on 1.0.0 and closed ones on 2.0.0, 3.0.0 and 4.0.0; nothing on 0.5.0.
  await noteRuntimeReleaseUser([join(root, '1.0.0', 'bin')], process.pid)
  for (const version of ['2.0.0', '3.0.0', '4.0.0']) {
    await noteRuntimeReleaseUser([join(root, version, 'bin', 'claude')], exited.pid)
  }

  expect(await reclaimRuntimeReleases(root, ['5.0.0'])).toEqual([])
  expect(versions.filter((version) => existsSync(join(root, version)))).toEqual([
    '1.0.0',
    '4.0.0',
    '5.0.0'
  ])
})
