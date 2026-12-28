import { defineFixture } from '@/component-fixtures/component-fixture'
import { expectElementWraps } from '@/component-fixtures/expect-element-wraps'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { TerminalWindowsShellSection } from './TerminalWindowsShellSection'

// 752 is the Settings page's 720px content column plus the frame's padding.
export const pwshWithGitBash = defineFixture({
  width: 752,
  render: () => (
    <TerminalWindowsShellSection
      settings={getDefaultSettings('/home/fixture')}
      allowCustomShell
      windowsShell="powershell.exe"
      usesPwsh
      gitBashAvailable
      wslAvailable
      offersWsl={false}
      hasLocalWslDistro={false}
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

const wslNote = (offersWsl: boolean, width: number) =>
  defineFixture({
    width,
    setup: () => {
      Object.assign(window.api.runtimeEnvironments, { wslHosts: {} })
    },
    render: () => (
      <TerminalWindowsShellSection
        settings={getDefaultSettings('/home/fixture')}
        allowCustomShell
        windowsShell="powershell.exe"
        usesPwsh
        gitBashAvailable
        wslAvailable
        offersWsl={offersWsl}
        hasLocalWslDistro
        updateSettings={() => {}}
      />
    )
  })

export const switchedAwayFromWsl = wslNote(true, 752)
export const wslNotOffered = wslNote(false, 752)
export const wslNotOfferedNarrow = wslNote(false, 400)
