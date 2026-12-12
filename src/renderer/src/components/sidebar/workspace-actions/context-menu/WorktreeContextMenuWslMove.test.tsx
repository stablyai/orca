// @vitest-environment happy-dom
// #53572: a legacy \\wsl.localhost repo offered Move only from the repo header's menu, which
// shows only when the sidebar groups by project. The row's own menu must offer it too.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import WorktreeContextMenu from './WorktreeContextMenu'

const openWslMoveDialog = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/components/wsl-move/wsl-move-dialog-store', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openWslMoveDialog
}))

const REPO = {
  id: 'legacy',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\legacy',
  displayName: 'legacy',
  badgeColor: '#000',
  addedAt: 0
}
const UBUNTU_HOST = {
  id: 'wsl:ubuntu',
  name: 'Ubuntu',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
}

beforeAll(async () => {
  await import('./WorktreeContextMenuPopup')
})

const declineConfirmation = async (): Promise<boolean> => false

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  openWslMoveDialog.mockClear()
})

function setup(overrides: Partial<AppState> = {}, wslApi = true): void {
  const worktree = makeWorktree({
    id: `${REPO.id}::${REPO.path}`,
    repoId: REPO.id,
    path: REPO.path,
    displayName: 'Legacy Workspace'
  })
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: { ...window.api?.runtimeEnvironments, wslHosts: wslApi ? {} : undefined }
  })
  useAppStore.setState({
    repos: [REPO],
    worktreesByRepo: { [REPO.id]: [worktree] },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only experimentalWslHosts.
    settings: { experimentalWslHosts: true } as AppState['settings'],
    wslHostsAcceptNewWork: true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only name and orcadDeployment.
    runtimeEnvironments: [UBUNTU_HOST] as unknown as AppState['runtimeEnvironments'],
    ...overrides
  })
  render(
    <ConfirmationDialogContext.Provider value={declineConfirmation}>
      <TooltipProvider>
        <WorktreeContextMenu worktree={worktree}>
          <div>Legacy Workspace</div>
        </WorktreeContextMenu>
      </TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
}

async function openMenu(): Promise<void> {
  fireEvent.contextMenu(screen.getByText('Legacy Workspace'))
  await screen.findByRole('menu')
}

describe('Move to host from a repo row menu', () => {
  it('offers the move on a legacy repo row whatever the sidebar grouping, and moves the project', async () => {
    setup()
    await openMenu()
    const item = screen.getByRole('menuitem', { name: 'Move to Ubuntu host…' })
    // A left press first, as a real click has: the menu drops the right-click that opened it.
    fireEvent.pointerDown(item, { button: 0 })
    fireEvent.click(item)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(openWslMoveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ distro: 'Ubuntu', only: { kind: 'repo', id: REPO.id } })
    )
  })

  it.each<[string, Partial<AppState>, boolean]>([
    ['the distro has no WSL host', { runtimeEnvironments: [] }, true],
    ['new work is paused', { wslHostsAcceptNewWork: false }, true],
    ['the server files are missing', { wslHostServerFiles: 'missing' }, true],
    ['the repo lives on Windows', { repos: [{ ...REPO, path: 'C:\\code\\legacy' }] }, true],
    ['the preload has no WSL host API', {}, false]
  ])('stays hidden when %s', async (_name, overrides, wslApi) => {
    setup(overrides, wslApi)
    await openMenu()
    expect(screen.queryByRole('menuitem', { name: /Move to .* host/ })).toBeNull()
  })
})
