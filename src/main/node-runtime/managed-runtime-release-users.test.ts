import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { RUNTIME_RELEASE_RECEIPT } from './managed-runtime-release'
import { reclaimRuntimeReleases } from './managed-runtime-release-reclaim'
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
  const publish = async (version: string) => {
    await mkdir(join(root, version, 'bin'), { recursive: true })
    await writeFile(join(root, version, RUNTIME_RELEASE_RECEIPT), '{}')
  }
  // 4.0.0 is present when Orca first records, so an older Orca's terminals may still run it.
  await publish('4.0.0')
  await publish('5.0.0')
  expect(await reclaimRuntimeReleases(root, ['5.0.0'])).toEqual([])
  const versions = ['0.5.0', '1.0.0', '2.0.0', '3.0.0', '4.0.0', '5.0.0']
  for (const version of ['0.5.0', '1.0.0', '2.0.0', '3.0.0']) {
    await publish(version)
  }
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

// Each reclaim scans every running process, which takes seconds on a loaded host.
it('keeps a release a process runs from without having recorded itself', async () => {
  data = await mkdtemp(join(tmpdir(), 'orca-release-users-'))
  const root = join(data, 'agent-runtimes', 'claude')
  await mkdir(root, { recursive: true })
  expect(await reclaimRuntimeReleases(root, ['2.0.0'])).toEqual([])
  for (const version of ['1.0.0', '2.0.0']) {
    await mkdir(join(root, version, 'bin'), { recursive: true })
    await writeFile(join(root, version, RUNTIME_RELEASE_RECEIPT), '{}')
  }
  const script = join(root, '1.0.0', 'bin', 'agent.js')
  await writeFile(script, 'setInterval(() => {}, 1000)')
  // Started outside Orca's launch paths, so 1.0.0 has no record of it.
  const agent = spawn(process.execPath, [script], { stdio: 'ignore' })
  await once(agent, 'spawn')
  try {
    expect(await reclaimRuntimeReleases(root, ['2.0.0'])).toEqual([])
    expect(existsSync(script)).toBe(true)
  } finally {
    agent.kill()
    await once(agent, 'exit')
  }
  expect(await reclaimRuntimeReleases(root, ['2.0.0'])).toEqual([])
  expect(existsSync(join(root, '1.0.0'))).toBe(false)
  expect(existsSync(join(root, '2.0.0'))).toBe(true)
}, 60_000)

it('puts back a release a crash left retired while a process still uses it', async () => {
  data = await mkdtemp(join(tmpdir(), 'orca-release-users-'))
  const root = join(data, 'agent-runtimes', 'claude')
  await mkdir(root, { recursive: true })
  expect(await reclaimRuntimeReleases(root, ['2.0.0'])).toEqual([])
  const retired = join(root, '.retired-0f8d2c4e-9b1a-4c3d-8e7f-6a5b4c3d2e1f')
  for (const [folder, version] of [
    [retired, '1.0.0'],
    [join(root, '2.0.0'), '2.0.0']
  ] as const) {
    await mkdir(join(folder, 'bin'), { recursive: true })
    const receipt = {
      releaseId: 'a'.repeat(64),
      version,
      platform: process.platform,
      arch: process.arch,
      members: [{ path: 'bin/claude', bytes: 1 }]
    }
    await writeFile(join(folder, RUNTIME_RELEASE_RECEIPT), JSON.stringify(receipt))
  }
  // A live terminal's record, moved along with the folder.
  await mkdir(join(retired, '.orca-users'), { recursive: true })
  await writeFile(join(retired, '.orca-users', String(process.pid)), '')

  expect(await reclaimRuntimeReleases(root, ['2.0.0'])).toEqual([])
  expect((await readdir(root)).sort()).toEqual(['1.0.0', '2.0.0'])
})

it('rebuilds a baseline a failed write left empty, so later releases are still reclaimed', async () => {
  data = await mkdtemp(join(tmpdir(), 'orca-release-users-'))
  const root = join(data, 'agent-runtimes', 'claude')
  const publish = async (version: string) => {
    await mkdir(join(root, version, 'bin'), { recursive: true })
    await writeFile(join(root, version, RUNTIME_RELEASE_RECEIPT), '{}')
  }
  await publish('1.0.0')
  await publish('2.0.0')
  await writeFile(join(data, 'agent-runtimes', '.release-users-baseline.json'), '')

  expect(await reclaimRuntimeReleases(root, ['2.0.0'])).toEqual([])
  await publish('1.5.0')
  expect(await reclaimRuntimeReleases(root, ['2.0.0'])).toEqual([])
  expect(['1.0.0', '1.5.0', '2.0.0'].filter((v) => existsSync(join(root, v)))).toEqual([
    '1.0.0',
    '2.0.0'
  ])
})
