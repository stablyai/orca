import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { runtimeOwnedRepoState } from '@/store/repos/repo.test-fixture'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import { prepareDirectLaunchContext } from './launch-work-item-direct-preflight'

const REPO_ID = 'paired-repo'

function pairedWindowsRuntime(gitBashAvailable: boolean): void {
  useAppStore.setState({
    ...runtimeOwnedRepoState('server', REPO_ID, 'C:\\repos\\project'),
    // This client's own setting must not decide the paired server's shell.
    settings: createGlobalSettingsFixture({ terminalWindowsShell: 'powershell.exe' }),
    runtimeStatusByEnvironmentId: new Map([
      [
        'server',
        {
          checkedAt: 1,
          status: {
            ...createCompatibleRuntimeStatusResponse('paired-windows').result,
            hostPlatform: 'win32',
            terminalWindowsShell: 'git-bash',
            gitBashAvailable
          }
        }
      ]
    ])
  })
}

function preflightShell() {
  const context = prepareDirectLaunchContext(useAppStore.getState(), {
    repoId: REPO_ID,
    launchPlatform: 'darwin',
    openModalFallback: vi.fn()
  })
  return context && 'shell' in context ? context.shell : null
}

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it("checks PR Checks agent arguments with a paired Windows server's Git Bash", () => {
  pairedWindowsRuntime(true)
  expect(preflightShell()).toBe('posix')
})

it('falls back to PowerShell when the paired Windows server lacks Git Bash', () => {
  pairedWindowsRuntime(false)
  expect(preflightShell()).toBe('powershell')
})
