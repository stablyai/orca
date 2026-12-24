import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { describeMacDaemonCopy } from './macos-daemon-bundle'
import {
  claimReadyMacDaemonJitCopy,
  macDaemonJitCopiesToKeep,
  recordMacDaemonJitReady
} from './macos-daemon-jit-copy'

let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mac-jit-copy-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

async function addCopy(name: string, version?: string): Promise<string> {
  const directory = join(root, `terminal-host-${name}`)
  const { execPath, requiredPath } = describeMacDaemonCopy(directory, 'bun-jit')
  await mkdir(dirname(execPath), { recursive: true })
  await writeFile(execPath, name, { mode: 0o755 })
  await writeFile(requiredPath, '')
  if (version) {
    await recordMacDaemonJitReady(directory, version)
  }
  return directory
}

it('starts only a checked, unchanged copy of the running version', async () => {
  await addCopy('unchecked')
  const next = await addCopy('next', '1.4.323')
  expect(await claimReadyMacDaemonJitCopy(root, '1.4.322')).toBeNull()
  expect((await claimReadyMacDaemonJitCopy(root, 'v1.4.323'))?.directory).toBe(next)
  await appendFile(describeMacDaemonCopy(next, 'bun-jit').execPath, 'x')
  expect(await claimReadyMacDaemonJitCopy(root, '1.4.323')).toBeNull()
})

it('keeps this version and only the newest offered one, until that goes unused', async () => {
  await addCopy('old', '1.4.321')
  await addCopy('node')
  const current = await addCopy('current', '1.4.322')
  await addCopy('skipped', '1.4.323')
  const next = await addCopy('next', '1.4.324')
  expect(await macDaemonJitCopiesToKeep(root, '1.4.322')).toEqual(new Set([current, next]))
  const longAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000)
  for (const directory of [next, join(root, 'terminal-host-skipped'), current]) {
    await utimes(join(directory, 'ready-for'), longAgo, longAgo)
  }
  expect(await macDaemonJitCopiesToKeep(root, '1.4.322')).toEqual(new Set([current]))
})
