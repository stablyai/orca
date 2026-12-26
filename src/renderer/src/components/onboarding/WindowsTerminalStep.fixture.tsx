import { useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { getDefaultOnboardingState } from '../../../../shared/onboarding/onboarding-defaults'
import type { WslHostDistro } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import OnboardingFlow from './OnboardingFlow'

const distros: WslHostDistro[] = [
  { name: 'Ubuntu', state: 'stopped', version: 2, environmentId: null },
  { name: 'Debian', state: 'running', version: 2, environmentId: null }
]

function Setup() {
  const [onboarding, setOnboarding] = useState(() => ({
    ...getDefaultOnboardingState(),
    lastCompletedStep: 3
  }))
  return <OnboardingFlow onboarding={onboarding} onOnboardingChange={setOnboarding} />
}

const windowsStep = (terminalWindowsShell: string, acceptsNewWork = true) =>
  defineFixture({
    width: 1280,
    store: { wslHostsAcceptNewWork: acceptsNewWork },
    setup: () => {
      // The setup paints the theme from settings, so keep the fixture's.
      const settings = useAppStore.getState().settings
      useAppStore.setState({ settings: settings && { ...settings, terminalWindowsShell } })
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
      })
      Object.assign(window.api.wsl, {
        isAvailable: async () => true,
        listDistros: async () => distros.map((distro) => distro.name)
      })
      Object.assign(window.api.runtimeEnvironments, {
        wslHosts: { listDistros: async () => distros }
      })
    },
    render: () => (
      <div className="h-[900px]">
        <Setup />
      </div>
    )
  })

export const wslHosts = windowsStep('powershell.exe')
export const wslHostsWithWslDefault = windowsStep('wsl.exe')
export const wslHostsUnavailable = windowsStep('powershell.exe', false)
