import { useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { getDefaultOnboardingState } from '../../../../shared/onboarding/onboarding-defaults'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { WslHostDistro } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import OnboardingFlow from './OnboardingFlow'

const names = ['Ubuntu', 'Debian']

const host = (distro: string): PublicKnownRuntimeEnvironment => ({
  id: `wsl:${distro}`,
  name: distro,
  createdAt: 0,
  updatedAt: 0,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: '',
  orcadDeployment: { kind: 'wsl', distro, localPort: 1, remotePort: 1 }
})

function Setup() {
  const [onboarding, setOnboarding] = useState(() => ({
    ...getDefaultOnboardingState(),
    lastCompletedStep: 3
  }))
  return <OnboardingFlow onboarding={onboarding} onOnboardingChange={setOnboarding} />
}

const windowsStep = (
  terminalWindowsShell: string,
  { acceptsNewWork = true, added = [] }: { acceptsNewWork?: boolean; added?: string[] } = {}
) =>
  defineFixture({
    width: 1280,
    store: { wslHostsAcceptNewWork: acceptsNewWork, runtimeEnvironments: added.map(host) },
    setup: () => {
      const hosts = new Set(added)
      // The setup paints the theme from settings, so keep the fixture's.
      const settings = useAppStore.getState().settings
      useAppStore.setState({ settings: settings && { ...settings, terminalWindowsShell } })
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
      })
      const { call } = window.api.runtime
      const answers: Record<string, unknown> = {
        'host.wsl.isAvailable': true,
        'host.wsl.listDistros': names
      }
      Object.assign(window.api.runtime, {
        call: async (request: Parameters<typeof call>[0]) =>
          request.method in answers ? { ok: true, result: answers[request.method] } : call(request)
      })
      Object.assign(window.api.runtimeEnvironments, {
        list: async () => [...hosts].map(host),
        wslHosts: {
          listDistros: async (): Promise<WslHostDistro[]> =>
            names.map((name) => ({
              name,
              state: name === 'Debian' ? 'running' : 'stopped',
              version: 2,
              environmentId: hosts.has(name) ? `wsl:${name}` : null
            })),
          add: async ({ distro }: { distro: string }) => {
            hosts.add(distro)
            return { ok: true, environmentId: `wsl:${distro}` }
          }
        }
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
export const wslHostsUnavailable = windowsStep('powershell.exe', { acceptsNewWork: false })
export const wslHostAdded = windowsStep('powershell.exe', { added: ['Ubuntu'] })
export const allWslHostsAdded = windowsStep('powershell.exe', { added: names })
