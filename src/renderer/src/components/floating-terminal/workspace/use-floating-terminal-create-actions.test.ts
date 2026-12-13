import { afterEach, expect, it, vi } from 'vitest'

const { toastError, openNewBrowserTabInActiveWorkspace } = vi.hoisted(() => ({
  toastError: vi.fn(),
  openNewBrowserTabInActiveWorkspace: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({ activeGroupIdByWorktree: {}, openNewBrowserTabInActiveWorkspace })
  }
}))
vi.mock('@/store/terminals/tabs/creation/terminal-active-workspace-creation', () => ({
  openNewTerminalTabInWorkspace: vi.fn()
}))
vi.mock('./open-document-in-floating-workspace', () => ({
  openDocumentInFloatingWorkspace: vi.fn()
}))

import { floatingTerminalCreateActions } from './use-floating-terminal-create-actions'

it('shows the floating browser tab failure without the Electron IPC wrapper', async () => {
  openNewBrowserTabInActiveWorkspace.mockRejectedValueOnce(
    new Error(
      "Error invoking remote method 'runtimeEnvironments:call': Error: The paired host is offline"
    )
  )

  floatingTerminalCreateActions.createFloatingBrowserTab()

  await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith('The paired host is offline'))
})

afterEach(() => {
  vi.clearAllMocks()
})
