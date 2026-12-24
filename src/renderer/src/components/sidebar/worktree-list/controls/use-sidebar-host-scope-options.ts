import { selectWslHostsServing } from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectEphemeralVmHostLifecycles } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import { readUiLanguageMemoInput } from '@/i18n/ui-language-memo-input'
import { getHostDisplayLabelOverrides } from '../../../../../../shared/execution-host/host-setting-overrides'
import {
  buildSidebarHostOptions,
  buildSidebarHostScopeOptions,
  type SidebarHostOption,
  type SidebarHostScopeOption
} from './sidebar-host-options'
import { isExecutionHostHidden } from '../../../../../../shared/execution-host/hidden-remote-hosts'
import { useHiddenExecutionHostIds } from '@/runtime/hosts/hidden/use-hidden-remote-hosts'

/** Share live host derivation between the scope strip and workspace options. */
export function useSidebarHostScopeOptions(): {
  hostOptions: SidebarHostOption[]
  hostScopeOptions: SidebarHostScopeOption[]
} {
  const { i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? i18n.language
  const repos = useAppStoreKey('repos')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const settings = useAppStoreKey('settings')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const wslHostStatuses = useAppStoreKey('wslHostStatuses')
  const wslHostServerFilesMissing = useAppStoreKey(
    'wslHostServerFiles',
    (wslHostServerFiles) => wslHostServerFiles === 'missing'
  )
  const ephemeralVmHosts = useAppStore(selectEphemeralVmHostLifecycles)

  const hiddenHostIds = useHiddenExecutionHostIds()
  const hostLabelOverrides = useMemo(() => getHostDisplayLabelOverrides(settings), [settings])
  const hostOptions = useMemo(() => {
    readUiLanguageMemoInput(language)
    return buildSidebarHostOptions({
      repos,
      sshTargetLabels,
      sshConnectionStates,
      settings,
      runtimeEnvironments,
      runtimeStatusByEnvironmentId,
      hostLabelOverrides,
      wslHostStatuses,
      wslHostsEnabled: selectWslHostsServing({ settings, runtimeEnvironments }),
      wslHostServerFilesMissing,
      ephemeralVmHosts
    }).filter((host) => !isExecutionHostHidden(host.id, hiddenHostIds))
  }, [
    repos,
    sshTargetLabels,
    sshConnectionStates,
    settings,
    runtimeEnvironments,
    runtimeStatusByEnvironmentId,
    hostLabelOverrides,
    wslHostStatuses,
    wslHostServerFilesMissing,
    ephemeralVmHosts,
    hiddenHostIds,
    language
  ])
  const hostScopeOptions = useMemo(() => buildSidebarHostScopeOptions(hostOptions), [hostOptions])

  return { hostOptions, hostScopeOptions }
}
