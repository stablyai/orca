// A holder this process spawned witnesses its distro runs until its wsl.exe exits, whatever the
// code (`wsl --shutdown` ends it with 0, which notes no stop): background spawns then skip a list.
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { isWslDistroWitnessedRunning } from '../execution/wsl-running-witness'
import { createWslDistroHolder } from './wsl-distro-holder'
import type { WslDistroHolderChild } from './wsl-distro-holder-types'

const dirs: string[] = []
afterEach(async () => {
  await removeTempDirs(dirs.splice(0))
})

it('witnesses the distro while the holder it spawned lives, and not after it exits', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-wsl-holder-witness-'))
  dirs.push(userDataPath)
  const child = Object.assign(new EventEmitter(), {
    pid: 4300,
    unref: () => {},
    kill: () => true
  }) satisfies WslDistroHolderChild
  const holder = createWslDistroHolder({
    userDataPath,
    queryProcess: async () => ({ status: 'missing' }),
    spawnHolder: () => {
      queueMicrotask(() => child.emit('spawn'))
      return child
    },
    listRunningDistros: async () => ['WitnessDistro'],
    noteMayHaveStopped: () => {},
    sleep: async () => {}
  })
  expect(await holder.ensureHeld('WitnessDistro')).toMatchObject({ outcome: 'spawned' })
  expect(isWslDistroWitnessedRunning('WitnessDistro')).toBe(true)
  child.emit('exit', 0, null)
  expect(isWslDistroWitnessedRunning('WitnessDistro')).toBe(false)
})
