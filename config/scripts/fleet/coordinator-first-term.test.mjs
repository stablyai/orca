import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  mayLead,
  prepareUserData
} from '../../../resources/fleet/coordinator-chart/files/ha/first-term.mjs'

describe('HA coordinator first term (single -> HA keeps replica 0 state)', () => {
  let dir
  afterEach(async () => {
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps a single coordinator volume until the store is seeded, and clears it only after', async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-ha-first-term-'))
    await writeFile(join(dir, 'orca-devices.json'), '{"devices":[1]}')
    await writeFile(join(dir, 'orca.db'), 'sqlite')

    expect(await prepareUserData(dir, { seeded: false })).toBe('kept')
    expect(await readFile(join(dir, 'orca-devices.json'), 'utf8')).toBe('{"devices":[1]}')
    expect((await readdir(dir)).sort()).toEqual(['orca-devices.json', 'orca.db'])

    expect(await prepareUserData(dir, { seeded: true })).toBe('cleared')
    expect(await readdir(dir)).toEqual([])
  })

  it('lets only replica 0 lead before seeding', () => {
    expect(mayLead({ seeded: false, podName: 'orca-coordinator-0' })).toBe(true)
    expect(mayLead({ seeded: false, podName: 'orca-coordinator-1' })).toBe(false)
    expect(mayLead({ seeded: true, podName: 'orca-coordinator-1' })).toBe(true)
  })
})
