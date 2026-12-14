import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectStateFiles,
  restoreStateFiles
} from '../../../resources/fleet/coordinator-chart/files/ha/state-files.mjs'

describe('HA coordinator state hand-over', () => {
  const dirs = []
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('hands over per-profile files and restores them on the next leader', async () => {
    const leader = await mkdtemp(join(tmpdir(), 'orca-ha-state-leader-'))
    const next = await mkdtemp(join(tmpdir(), 'orca-ha-state-next-'))
    dirs.push(leader, next)
    await mkdir(join(leader, 'profiles', 'p1', 'cache'), { recursive: true })
    await writeFile(join(leader, 'orca-devices.json'), '{"devices":[1]}')
    await writeFile(join(leader, 'profiles', 'p1', 'orca-secret-protection.json'), '{"p":1}')
    await writeFile(join(leader, 'profiles', 'p1', 'browser-host-client-identity.json'), '{"id":1}')
    await writeFile(
      join(leader, 'profiles', 'p1', 'cache', 'orca-secret-protection.json'),
      'not handed over'
    )

    const files = await collectStateFiles(leader)
    expect(Object.keys(files).sort()).toEqual([
      'orca-devices.json',
      'profiles/p1/browser-host-client-identity.json',
      'profiles/p1/orca-secret-protection.json'
    ])

    await restoreStateFiles(next, files)
    expect(
      await readFile(join(next, 'profiles', 'p1', 'orca-secret-protection.json'), 'utf8')
    ).toBe('{"p":1}')
    expect(
      await readFile(join(next, 'profiles', 'p1', 'browser-host-client-identity.json'), 'utf8')
    ).toBe('{"id":1}')
  })
})
