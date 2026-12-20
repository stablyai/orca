// An offline bridge project's Git read must refuse before the direct-read environment probe runs wsl.exe.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted((): { probed: string[] } => ({ probed: [] }))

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
