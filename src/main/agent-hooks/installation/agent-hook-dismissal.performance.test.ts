import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  routeLocalGitOptions,
  setBackgroundWslGitGate,
  setLocalGitRuntimeRouter
} from '../../git/command-runner/host-routing/local-git-runtime-route'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState,
  withPlatform
} from '../../persistence/persistence-test-harness'
import { installProjectRuntimeGitRouter } from '../../workspaces/execution-host/project-runtime-git-router'
import { createAgentHookConsentService } from './agent-hook-consent-service'

afterEach(async () => {
  setLocalGitRuntimeRouter(null)
  setBackgroundWslGitGate(null)
  vi.unstubAllEnvs()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it.each([750, 7500])(
  'dismissal preserves the Windows Git route table for %i repos',
  async (size) => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-hook-dismissal-routing-'))
    vi.stubEnv('ORCA_INTERNAL_WSL_HOSTS', '1')
    const store = createStore()
    await withPlatform('win32', async () => {
      store.updateSettings({
        experimentalWslHosts: true,
        localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' }
      })
      const repos = Array.from({ length: size }, (_, index) =>
        makeRepo({ id: String(index), path: `C:/repos/${index}` })
      )
      let visited = 0
      installProjectRuntimeGitRouter({
        getRepos: () => {
          visited += repos.length
          return repos
        },
        getSettings: () => store.getSettings(),
        getProjects: () => store.getProjects(),
        getAllWorktreeMeta: () => store.getAllWorktreeMeta(),
        onStateWritten: (listener) => store.onStateWritten(listener)
      })
      const route = () =>
        routeLocalGitOptions<{ cwd: string; wslDistro?: string }>({ cwd: 'C:/repos/0' }).wslDistro
      expect(route()).toBe('Ubuntu')
      expect(visited).toBe(size)

      const consent = createAgentHookConsentService(store, { shouldHydrateShellPath: false })
      consent.dismiss('claude')
      expect(route()).toBe('Ubuntu')
      expect(visited).toBe(size)

      store.updateSettings({ localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Debian' } })
      expect(route()).toBe('Debian')
      expect(visited).toBe(2 * size)
      store.updateSettings({ experimentalWslHosts: false })
      expect(route()).toBeUndefined()
    })
  }
)
