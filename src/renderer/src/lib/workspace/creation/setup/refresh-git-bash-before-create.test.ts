// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { resolveCreatedTabShellOverride } from '@/store/terminals/tabs/creation/terminal-workspace-routing'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { makeVisiblePendingWorktreeCreation } from '../pending-worktree-creation.test-fixture'
import { refreshGitBashBeforeCreate } from './refresh-git-bash-before-create'

const newTabShell = (): string | undefined =>
  resolveCreatedTabShellOverride(undefined, 'git-bash', false, null, false, undefined)
const searchDisk = vi.fn(async () => ({ ok: true, result: true }))

beforeEach(() => {
  searchDisk.mockClear()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0')
  Object.assign(window, {
    api: {
      runtime: {
        call: searchDisk,
        getStatus: () => new Promise(() => {})
      }
    }
  })
  setLocalRuntimeCapabilitiesForTests([], false)
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home'), terminalWindowsShell: 'git-bash' },
    pendingWorktreeCreations: {}
  })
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
