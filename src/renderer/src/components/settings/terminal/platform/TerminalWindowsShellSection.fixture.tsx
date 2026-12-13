import { useState, type ReactNode } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { TerminalWindowsShellSection } from './TerminalWindowsShellSection'

function InteractiveShellSection({
  initialShell = 'powershell.exe',
  usesPwsh = true,
  gitBashAvailable = true
}: {
  initialShell?: string
  usesPwsh?: boolean
  gitBashAvailable?: boolean
}): React.JSX.Element {
  const [windowsShell, setWindowsShell] = useState(initialShell)
  return (
    <TerminalWindowsShellSection
      windowsShell={windowsShell}
      usesPwsh={usesPwsh}
      gitBashAvailable={gitBashAvailable}
      updateSettings={(updates) => {
        if (updates.terminalWindowsShell !== undefined) {
          setWindowsShell(updates.terminalWindowsShell)
        }
      }}
    />
  )
}

function Frame({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="settings-view-shell bg-background p-4">{children}</div>
}

export const narrow = defineFixture({
  width: 288,
  render: () => (
    <Frame>
      <InteractiveShellSection />
    </Frame>
  )
})

export const medium = defineFixture({
  width: 422,
  render: () => (
    <Frame>
      <InteractiveShellSection />
    </Frame>
  )
})

export const wide = defineFixture({
  width: 752,
  render: () => (
    <Frame>
      <InteractiveShellSection />
    </Frame>
  )
})

export const narrowWsl = defineFixture({
  width: 288,
  render: () => (
    <Frame>
      <InteractiveShellSection initialShell="wsl.exe" />
    </Frame>
  )
})

export const extremeZoom = defineFixture({
  width: 196,
  render: () => (
    <Frame>
      <InteractiveShellSection />
    </Frame>
  )
})
