// An offline bridge project's Git must refuse before anything reaches the distro: the direct-read
// environment probe (wsl.exe), the fetch-head lock's git-dir lookup (9P), or Git itself.
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted((): { probed: string[]; touched: string[]; spawned: string[] } => ({
  probed: [],
  touched: [],
  spawned: []
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const record =
    <A extends unknown[], R>(name: string, call: (...args: A) => R) =>
    (...args: A): R => {
      fake.touched.push(`${name} ${String(args[0])}`)
      return call(...args)
    }
  return {
    ...actual,
    realpath: record('realpath', actual.realpath),
    stat: record('stat', actual.stat),
    readFile: record('readFile', actual.readFile)
  }
})
vi.mock('./process-capture/exec-file-capture', () => ({
  execFileCapture: async (command: string) => {
    fake.spawned.push(command)
    return { stdout: '', stderr: '' }
  },
  execFileCaptureToTermination: async (command: string) => {
    fake.spawned.push(command)
    return { stdout: '', stderr: '' }
  }
}))

vi.mock('./host-routing/wsl-git-read-environment', () => ({
  isWslGitReadEnvironmentSettled: () => false,
  getWslGitReadEnvironment: async (distro: string) => {
    fake.probed.push(distro)
    return null
  },
  peekWslGitReadEnvironment: () => undefined,
  invalidateWslGitReadEnvironment: () => {},
  disableWslGitReadEnvironment: () => {},
  WSL_GIT_READ_ENVIRONMENT_WAIT_MS: 10
}))

import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots
} from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { gitExecFileAsync } from './git-exec-file'

const platform = process.platform
const repo = '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  fake.probed = []
  fake.touched = []
  fake.spawned = []
  noteWslBridgeOffline(true)
  setWslBridgeOfflineProjectRoots(() => [repo])
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  resetWslBridgeOfflineForTests()
})

it('refuses git status in an offline bridge project without probing the distro', async () => {
  await expect(gitExecFileAsync(['status', '--porcelain=v2'], { cwd: repo })).rejects.toMatchObject(
    { code: 'WSL_BRIDGE_OFFLINE' }
  )
  expect(fake.probed).toEqual([])
})

it.each([['fetch'], ['pull']])(
  'refuses git %s in an offline bridge project before its fetch-head lock reads the project',
  async (subcommand) => {
    await expect(gitExecFileAsync([subcommand, 'origin'], { cwd: repo })).rejects.toMatchObject({
      code: 'WSL_BRIDGE_OFFLINE'
    })
    expect(fake.touched.filter((call) => call.includes('wsl.localhost'))).toEqual([])
    expect(fake.spawned).toEqual([])
  }
)
