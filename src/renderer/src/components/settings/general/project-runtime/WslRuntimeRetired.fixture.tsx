import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import type { Project } from '#shared/project/project-types'
import { ProjectWindowsRuntimeSetting } from '../../repository/runtime/ProjectWindowsRuntimeSetting'
import { DefaultWindowsProjectRuntimeSetting } from './DefaultWindowsProjectRuntimeSetting'

const project: Project = {
  id: 'storefront',
  displayName: 'storefront',
  badgeColor: '#000000',
  sourceRepoIds: ['storefront'],
  createdAt: 0,
  updatedAt: 0
}
const settings = { localWindowsRuntimeDefault: { kind: 'windows-host' as const } }
const wsl = { wslAvailable: true, wslDistros: ['Ubuntu'], wslCapabilitiesLoading: false }

const pickers = (hostsOn: boolean) =>
  defineFixture({
    width: 720,
    store: { wslHostsAcceptNewWork: true, wslHostServerFiles: 'present' },
    setup: () => {
      const current = useAppStore.getState().settings
      useAppStore.setState({
        settings: current && { ...current, experimentalWslHosts: hostsOn }
      })
      Object.assign(window.api.runtimeEnvironments, { wslHosts: {} })
    },
    render: () => (
      <div className="space-y-6 p-4">
        <DefaultWindowsProjectRuntimeSetting
          settings={settings}
          updateSettings={() => {}}
          wslSupportedPlatform
          {...wsl}
        />
        <ProjectWindowsRuntimeSetting
          project={project}
          settings={settings}
          isLocalWindowsProject
          updateProject={() => {}}
          {...wsl}
        />
      </div>
    )
  })

export const wslHostsOff = pickers(false)
export const wslHostsOn = pickers(true)
