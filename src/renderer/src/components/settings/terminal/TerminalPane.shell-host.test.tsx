// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { TerminalPane } from './TerminalPane'

vi.mock('./session-management/ManageSessionsSection', () => ({
  ManageSessionsSection: () => null
}))

beforeEach(() => {
  useAppStore.setState({ settingsSearchQuery: '' })
})
afterEach(cleanup)

function renderPane(hosts: { isLocalWindowsHost: boolean; isWindowsTerminalHost: boolean }) {
  render(
    <TerminalPane
      settings={getDefaultSettings('/tmp/fixture-home')}
      updateSettings={() => {}}
      scrollbackMode="preset"
      setScrollbackMode={() => {}}
      pwshAvailable
      gitBashAvailable
      {...hosts}
    />
  )
  return {
    posixShell: screen.queryByText('Terminal shell'),
    windowsShell: screen.queryByText('Windows shell'),
    gitBash: screen.queryByRole('radio', { name: 'Git Bash' })
  }
}

it('shows only the Windows shell controls on a Windows desktop scoped to a Linux host', () => {
  const pane = renderPane({ isLocalWindowsHost: true, isWindowsTerminalHost: false })

  expect(pane.windowsShell).not.toBeNull()
  expect(pane.gitBash).not.toBeNull()
  expect(pane.gitBash?.getAttribute('aria-disabled')).not.toBe('true')
  expect(pane.posixShell).toBeNull()
})

it('shows the Windows and local POSIX shell controls on a macOS desktop scoped to a Windows host', () => {
  const pane = renderPane({ isLocalWindowsHost: false, isWindowsTerminalHost: true })

  expect(pane.windowsShell).not.toBeNull()
  expect(pane.posixShell).not.toBeNull()
})

it('shows only the POSIX shell control on a macOS desktop scoped to a Linux host', () => {
  const pane = renderPane({ isLocalWindowsHost: false, isWindowsTerminalHost: false })

  expect(pane.windowsShell).toBeNull()
  expect(pane.posixShell).not.toBeNull()
})
