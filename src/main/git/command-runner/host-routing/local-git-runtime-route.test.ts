import { afterEach, expect, it, vi } from 'vitest'
import { localGitRuntimeDistro, setLocalGitRuntimeRouter } from './local-git-runtime-route'

afterEach(() => {
  setLocalGitRuntimeRouter(null)
  vi.unstubAllGlobals()
})

it('reports the distro only where local Git calls would actually be routed', () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  expect(localGitRuntimeDistro('C:\\proj')).toBeUndefined()
  setLocalGitRuntimeRouter((cwd) => (cwd.startsWith('C:\\wsl') ? 'Ubuntu' : undefined))
  expect(localGitRuntimeDistro('C:\\wsl\\repo')).toBe('Ubuntu')
  expect(localGitRuntimeDistro('C:\\host\\repo')).toBeUndefined()
  // Non-drive paths never reach the router, as in routeLocalGitOptions.
  setLocalGitRuntimeRouter(() => 'Ubuntu')
  expect(localGitRuntimeDistro('\\\\wsl.localhost\\Ubuntu\\repo')).toBeUndefined()
  vi.stubGlobal('process', { ...process, platform: 'darwin' })
  expect(localGitRuntimeDistro('C:\\wsl\\repo')).toBeUndefined()
})
