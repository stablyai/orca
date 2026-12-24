// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  refreshLocalRuntimeCapabilities,
  setLocalRuntimeCapabilitiesForTests
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { resolveCreatedTabShellOverride } from '@/store/terminals/tabs/creation/terminal-workspace-routing'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { makeVisiblePendingWorktreeCreation } from '../pending-worktree-creation.test-fixture'
import { refreshGitBashBeforeCreate } from './refresh-git-bash-before-create'

const newTabShell = (): string | undefined =>
  resolveCreatedTabShellOverride(undefined, 'git-bash', false, null, false, undefined)

let answerStatus: (gitBashAvailable: boolean) => void
const searchDisk = vi.fn(async () => true)

beforeEach(() => {
  searchDisk.mockClear()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0')
  Object.assign(window, {
    api: {
      gitBash: { isAvailable: searchDisk },
      runtime: {
        getStatus: () =>
          new Promise((resolve) => {
            answerStatus = (gitBashAvailable) => resolve({ capabilities: [], gitBashAvailable })
          })
      }
    }
  })
  setLocalRuntimeCapabilitiesForTests([], false)
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home'), terminalWindowsShell: 'git-bash' },
    pendingWorktreeCreations: {}
  })
})

it('keeps a just-installed Git Bash when an older status answer lands late', async () => {
  expect(newTabShell()).toBe('powershell.exe')
  const olderStatus = refreshLocalRuntimeCapabilities()
  refreshGitBashBeforeCreate()
  await vi.waitFor(() => expect(newTabShell()).toBe('git-bash'))
  answerStatus(false)
  await olderStatus
  expect(newTabShell()).toBe('git-bash')
})

it('never changes the shell under a create that already quoted its command', async () => {
  const create = makeVisiblePendingWorktreeCreation('a')
  useAppStore.setState({ pendingWorktreeCreations: { a: { ...create, status: 'creating' } } })
  refreshGitBashBeforeCreate()
  await Promise.resolve()
  expect(searchDisk).not.toHaveBeenCalled()
  expect(newTabShell()).toBe('powershell.exe')

  useAppStore.setState({ pendingWorktreeCreations: { a: { ...create, status: 'error' } } })
  refreshGitBashBeforeCreate()
  await vi.waitFor(() => expect(newTabShell()).toBe('git-bash'))
})
