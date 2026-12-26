// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { WslMoveOutsideFolders } from '../../../../shared/wsl-move/wsl-move-repo-folders'
import { getWslMoveDialog, setWslMoveDialog } from './wsl-move-dialog-store'
import { WslMoveOutsideFolderList } from './WslMoveOutsideFolderList'

const openSettingsTarget = vi.fn()
const openSettingsPage = vi.fn()

afterEach(() => {
  cleanup()
  setWslMoveDialog({ stage: 'closed' })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function show(outside: WslMoveOutsideFolders): void {
  useAppStore.setState({ openSettingsTarget, openSettingsPage })
  setWslMoveDialog({ stage: 'loading', distro: 'Ubuntu' })
  render(<WslMoveOutsideFolderList outside={{ ...outside, repoId: 'app' }} distro="Ubuntu" />)
}

it("leaves the dialog for the project's settings when only its Worktree location is outside", () => {
  show({ worktreeLocation: 'C:\\trees', folders: [] })
  fireEvent.click(screen.getByRole('button'))
  expect(getWslMoveDialog().stage).toBe('closed')
  expect(openSettingsTarget).toHaveBeenCalledWith({ pane: 'repo', repoId: 'app' })
  expect(openSettingsPage).toHaveBeenCalledOnce()
})

it('names three folders at most, the setting among them, and never sells it as the whole fix', () => {
  show({ worktreeLocation: 'C:\\trees', folders: ['D:\\a', 'D:\\b', 'D:\\c', 'D:\\d'] })
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    expect.stringContaining('C:\\trees'),
    'D:\\a',
    'D:\\b',
    'and 2 more'
  ])
  expect(screen.queryByRole('button')).toBeNull()
})
