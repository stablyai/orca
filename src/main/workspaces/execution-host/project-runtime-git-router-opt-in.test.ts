import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as LocalRouteModule from '../../git/command-runner/host-routing/local-git-runtime-route'

const route = vi.hoisted((): { installed: boolean[] } => ({ installed: [] }))
vi.mock(
  '../../git/command-runner/host-routing/local-git-runtime-route',
  async (importOriginal) => ({
    ...(await importOriginal<typeof LocalRouteModule>()),
    setLocalGitRuntimeRouter: (router: unknown) => route.installed.push(router !== null),
    setBackgroundWslGitGate: () => {}
  })
)
vi.mock('../../wsl/filesystem/wsl-automount-root', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  followWslAutomountRoots: () => {},
  onWslAutomountRootsChanged: () => {}
}))

import { installProjectRuntimeGitRouter } from './project-runtime-git-router'

const realPlatform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  route.installed = []
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
})

// Graduation: the router routes by default and stops the moment the switch is turned off.
it('routes by default and stops when the WSL hosts switch is turned off', () => {
  let settings: { experimentalWslHosts?: boolean } = {}
  let written: (domains: readonly string[] | undefined) => void = () => {}
  installProjectRuntimeGitRouter({
    getRepos: () => [],
    getProjects: () => [],
    getSettings: () => settings,
    getAllWorktreeMeta: () => ({}),
    onStateWritten: (listener) => {
      written = listener
      return () => {}
    }
  })
  expect(route.installed.at(-1)).toBe(true)

  settings = { experimentalWslHosts: false }
  written(['settings'])
  expect(route.installed.at(-1)).toBe(false)

  settings = { experimentalWslHosts: true }
  written(['settings'])
  expect(route.installed.at(-1)).toBe(true)
})
