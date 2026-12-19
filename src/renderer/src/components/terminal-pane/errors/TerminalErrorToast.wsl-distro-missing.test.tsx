// @vitest-environment happy-dom
// A project whose WSL distro isn't installed is a user state: the setting's next steps, no issue link.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { terminalSpawnRepairRefusal } from '../../../../../shared/execution-host/project-runtime-terminal-refusal'
import { TerminalErrorToast } from './TerminalErrorToast'

afterEach(cleanup)

function renderToast(error: string, wslBridgeDistro: string | null = null): string {
  render(
    <TooltipProvider>
      <TerminalErrorToast error={error} wslBridgeDistro={wslBridgeDistro} onDismiss={() => {}} />
    </TooltipProvider>
  )
  return screen.getByRole('alert').textContent ?? ''
}

function refusal(source: 'project-override' | 'global-default'): string {
  const text = terminalSpawnRepairRefusal({
    projectId: 'p1',
    preferredRuntime: { kind: 'wsl', distro: 'Ubuntu' },
    reason: 'wsl-distro-missing',
    source,
    cacheKey: 'p1:repair:wsl-distro-missing:Ubuntu'
  })
  return `Error invoking remote method 'pty:spawn': Error: ${text}`
}

const NOT_INSTALLED =
  'Ubuntu is not installed in WSL. Choose an installed distro or switch this project to Windows.'
const FOLLOWS_DEFAULT = 'This project follows the default in Settings > Project Runtime.'
const SHARE_STEPS = 'reinstall or import it, or remove the project from Quibo'

it('gives a project override the setting copy, without share steps or an issue link', () => {
  const text = renderToast(refusal('project-override'))
  expect(text).toContain(NOT_INSTALLED)
  expect(text).not.toContain(FOLLOWS_DEFAULT)
  expect(text).not.toContain(SHARE_STEPS)
  expect(text).not.toContain('wsl-distro-missing')
  expect(screen.queryByText('file an issue')).toBeNull()
})

it('names the global default as the setting to change', () => {
  const text = renderToast(refusal('global-default'))
  expect(text).toContain(NOT_INSTALLED)
  expect(text).toContain(FOLLOWS_DEFAULT)
  expect(screen.queryByText('file an issue')).toBeNull()
})

it('adds reinstall-or-remove steps for a project opened from that distro share', () => {
  const text = renderToast(refusal('project-override'), 'Ubuntu')
  expect(text).toContain(NOT_INSTALLED)
  expect(text).toContain(SHARE_STEPS)
})

it('explains the bare code from an older host', () => {
  const text = renderToast(
    'Project runtime requires repair before terminal spawn: wsl-distro-missing'
  )
  expect(text).toContain("This project's WSL distro is not installed.")
  expect(text).not.toContain('wsl-distro-missing')
  expect(screen.queryByText('file an issue')).toBeNull()
})

it('keeps the issue link when another error shares the pane', () => {
  renderToast(`${refusal('project-override')}\nFailed to spawn shell "pwsh.exe": spawn ENOENT`)
  expect(screen.getByText('file an issue')).toBeTruthy()
})

it('keeps the issue link for an unrelated spawn error', () => {
  renderToast('Failed to spawn shell "wsl.exe": spawn wsl.exe ENOENT')
  expect(screen.getByText('file an issue')).toBeTruthy()
})
