import { defineFixture } from '@/component-fixtures/component-fixture'
import { expectElementWraps } from '@/component-fixtures/expect-element-wraps'
import { TerminalWindowsShellSection } from './TerminalWindowsShellSection'

// 752 is the Settings page's 720px content column plus the frame's padding.
export const pwshWithGitBash = defineFixture({
  width: 752,
  render: () => (
    <TerminalWindowsShellSection
      windowsShell="powershell.exe"
      usesPwsh
      gitBashAvailable
      wslAvailable={false}
      updateSettings={() => {}}
    />
  ),
  interact: async (frame) => {
    for (const label of ['PowerShell (pwsh)', 'Command Prompt', 'Git Bash']) {
      await expectElementWraps(
        () => frame.querySelector(`[role="radio"][aria-label="${label}"]`),
        label
      )
    }
  }
})

export const powershellWithWsl = defineFixture({
  width: 752,
  render: () => (
    <TerminalWindowsShellSection
      windowsShell="powershell.exe"
      usesPwsh
      gitBashAvailable
      wslAvailable
      updateSettings={() => {}}
    />
  ),
  interact: async (frame) => {
    for (const label of ['PowerShell (pwsh)', 'Command Prompt', 'Git Bash', 'WSL']) {
      await expectElementWraps(
        () => frame.querySelector(`[role="radio"][aria-label="${label}"]`),
        label
      )
    }
  }
})
