// @vitest-environment happy-dom
// A bridge project whose distro was unregistered is a user state: plain next steps, no issue link.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { terminalSpawnRepairRefusal } from '../../../../../shared/execution-host/project-runtime-terminal-refusal'
import { TerminalErrorToast } from './TerminalErrorToast'

afterEach(cleanup)

function renderToast(error: string): HTMLElement {
  render(
    <TooltipProvider>
      <TerminalErrorToast error={error} onDismiss={() => {}} />
    </TooltipProvider>
  )
  return screen.getByRole('alert')
}

const refusal = terminalSpawnRepairRefusal({
  projectId: 'repo-1',
  preferredRuntime: { kind: 'wsl', distro: 'Ubuntu-24.04' },
  reason: 'wsl-distro-missing',
  source: 'project-override',
  cacheKey: 'repo-1:repair:wsl-distro-missing:Ubuntu-24.04'
})

it('names the missing distro with its next steps and no issue link', () => {
  const toast = renderToast(`Error invoking remote method 'pty:spawn': Error: ${refusal}`)
  expect(toast.textContent).toContain(
    'The WSL distro "Ubuntu-24.04" is no longer installed, so Orca can\'t open a terminal for this project. Reinstall or import the distro, or remove the project from Orca.'
  )
  expect(toast.textContent).not.toContain('wsl-distro-missing')
  expect(toast.textContent).not.toContain('requires repair')
  expect(screen.queryByText('file an issue')).toBeNull()
})

it('explains a refusal from an older host that did not name the distro', () => {
  const toast = renderToast(
    'Project runtime requires repair before terminal spawn: wsl-distro-missing'
  )
  expect(toast.textContent).toContain("This project's WSL distro is no longer installed")
  expect(toast.textContent).not.toContain('wsl-distro-missing')
  expect(screen.queryByText('file an issue')).toBeNull()
})

it('keeps the issue link for an unrelated spawn error', () => {
  renderToast('Failed to spawn shell "wsl.exe": spawn wsl.exe ENOENT')
  expect(screen.getByText('file an issue')).toBeTruthy()
})
