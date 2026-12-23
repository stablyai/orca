import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { selectSupervisedOrcadBoot } from './serve-orcad-slot-selection'
import { createProfile, HOST } from './testing/supervised-orcad-profile-fixture'

// #72446: package servers now take boot selection on every start; its host commands must not grow with the data folder.
async function packageBootCommands(unrelatedDirs: number, active: boolean): Promise<number> {
  const profile = await createProfile()
  const appRoot = join(profile.appRoot, '..', 'Orca', 'resources', 'app.asar.unpacked')
  await mkdir(join(appRoot, 'out'), { recursive: true })
  await mkdir(join(appRoot, '..', 'orcad-template'), { recursive: true })
  await writeFile(join(appRoot, 'out', 'package.json'), '{"version":"1.4.290"}')
  await writeFile(
    join(appRoot, '..', 'orcad-template', 'orcad-template.json'),
    '{"schemaVersion":3}'
  )
  for (let i = 0; i < unrelatedDirs; i++) {
    await mkdir(join(profile.userDataPath, '.orca-remote', `orcad-0.0.${i}+aaaaaaaaaaaa`))
  }
  if (!active) {
    await profile.writeRecord({ active: null, activeAppVersion: undefined })
  }
  profile.commands.length = 0
  const boot = await selectSupervisedOrcadBoot({
    appRoot,
    userDataPath: profile.userDataPath,
    conn: profile.conn,
    host: HOST
  })
  expect(boot.kind).toBe(active ? 'active' : 'base')
  return profile.commands.length
}

describe.skipIf(process.platform === 'win32')('package server boot selection', () => {
  it('runs the same host commands with 10 or 100 unrelated slots', async () => {
    expect(await packageBootCommands(10, false)).toBe(4)
    expect(await packageBootCommands(100, false)).toBe(4)
    expect(await packageBootCommands(10, true)).toBe(5)
    expect(await packageBootCommands(100, true)).toBe(5)
  })
})
