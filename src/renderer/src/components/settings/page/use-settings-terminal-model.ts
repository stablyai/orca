import { useMemo, useState } from 'react'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  isWindowsTerminalCapabilityHost,
  useLocalWindowsTerminalCapabilities,
  useWindowsTerminalCapabilities
} from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import { useWindowsTerminalCapabilityOwnerKey } from '@/runtime/hosts/capabilities/useWindowsTerminalCapabilityOwnerKey'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import {
  getSettingsEntryHostSelection,
  getSettingsProjectHostRepo
} from '../navigation/settings-project-list'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsNavigationModel } from '../navigation/use-settings-navigation-model'
import {
  getRuntimeTargetHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'

export function useSettingsTerminalModel(
  model: Pick<
    SettingsStoreModel,
    | 'settings'
    | 'settingsHostScope'
    | 'isWindows'
    | 'isWebClient'
    | 'settingsProjectList'
    | 'settingsProjectHostSelection'
    | 'settingsProjectSetupSelection'
    | 'repos'
    | 'mountedSectionIds'
    | 'setMountedSectionIds'
  >,
  navigation: Pick<SettingsNavigationModel, 'neededSectionIds'>
) {
  const scopeEnvironmentId = runtimeTargetEnvironmentId(model.settingsHostScope.target)
  const windowsTerminalCapabilityOwnerKey = useWindowsTerminalCapabilityOwnerKey(scopeEnvironmentId)
  const runtimeTarget = model.settingsHostScope.target
  const capabilityLoadTarget = useMemo(
    () => (model.isWebClient ? { kind: 'local' as const } : runtimeTarget),
    [model.isWebClient, runtimeTarget]
  )
  const hasActiveRuntimeEnvironment = scopeEnvironmentId !== null
  const needsRepoWindowsRuntimeCapabilities = [...navigation.neededSectionIds].some((sectionId) =>
    sectionId.startsWith('repo-')
  )
  const needsLocalWindowsRuntimeCapabilities =
    (model.isWindows || model.isWebClient) &&
    (navigation.neededSectionIds.has('agents') ||
      navigation.neededSectionIds.has('general') ||
      navigation.neededSectionIds.has('terminal') ||
      needsRepoWindowsRuntimeCapabilities)
  // Removed servers have no capabilities to load; never probe a substitute host.
  const shouldLoadWindowsTerminalCapabilities =
    model.settingsHostScope.available &&
    (hasActiveRuntimeEnvironment ||
      ((model.isWindows || model.isWebClient) &&
        (navigation.neededSectionIds.has('terminal') ||
          navigation.neededSectionIds.has('accounts') ||
          needsRepoWindowsRuntimeCapabilities ||
          (runtimeTarget.kind === 'local' && needsLocalWindowsRuntimeCapabilities))))
  // Capabilities describe the host selected in Settings.
  const windowsTerminalCapabilities = useWindowsTerminalCapabilities(
    shouldLoadWindowsTerminalCapabilities,
    true,
    windowsTerminalCapabilityOwnerKey,
    capabilityLoadTarget
  )
  // Global agent/project defaults belong to the desktop despite the active remote.
  const remoteViewLocalWindowsRuntimeCapabilities = useLocalWindowsTerminalCapabilities(
    needsLocalWindowsRuntimeCapabilities &&
      runtimeTarget.kind === 'environment' &&
      !model.isWebClient,
    true,
    'local'
  )
  const localWindowsRuntimeCapabilities =
    runtimeTarget.kind === 'local' || model.isWebClient
      ? windowsTerminalCapabilities
      : remoteViewLocalWindowsRuntimeCapabilities
  // Only Windows can show unavailable WSL controls; unsupported platforms must hide them.
  const runtimeWslSupportedPlatform = isWindowsTerminalCapabilityHost({
    isWindowsRenderer: model.isWindows,
    isWebClient: model.isWebClient,
    target: runtimeTarget,
    hostPlatform: windowsTerminalCapabilities.hostPlatform
  })
  const localWslSupportedPlatform = isWindowsTerminalCapabilityHost({
    isWindowsRenderer: model.isWindows,
    isWebClient: model.isWebClient,
    target: { kind: 'local' },
    hostPlatform: localWindowsRuntimeCapabilities.hostPlatform
  })
  // Windows shell controls describe this desktop when it runs Windows, else the scoped Windows host.
  const terminalWindowsShellCapabilities = localWslSupportedPlatform
    ? localWindowsRuntimeCapabilities
    : windowsTerminalCapabilities

  // Kept until Settings closes, so clicking another shell can be undone.
  const wslIsDefaultShell = model.settings?.terminalWindowsShell === 'wsl.exe'
  const [offersWslDefaultShell, setOffersWslDefaultShell] = useState(wslIsDefaultShell)
  if (wslIsDefaultShell && !offersWslDefaultShell) {
    setOffersWslDefaultShell(true)
  }

  if ([...navigation.neededSectionIds].some((id) => !model.mountedSectionIds.has(id))) {
    // Record needed sections during render to avoid a blank pass before an effect.
    model.setMountedSectionIds(navigation.neededSectionIds)
  }

  const fallbackHostId = getRuntimeTargetHostId(model.settingsHostScope.target)

  // Load hooks from the selected host’s repo ID, which may differ from the representative.
  const neededRepos = useMemo(() => {
    const reposByHostIdentity = new Map<string, Repo>()
    for (const settingsProject of model.settingsProjectList) {
      if (!navigation.neededSectionIds.has(`repo-${settingsProject.representativeRepoId}`)) {
        continue
      }
      const hostSelection = getSettingsEntryHostSelection(
        settingsProject,
        model.settingsProjectHostSelection,
        model.settingsProjectSetupSelection
      )
      const repo = getSettingsProjectHostRepo(
        settingsProject,
        model.repos,
        hostSelection.hostId,
        hostSelection.setupId,
        fallbackHostId
      )
      if (repo) {
        reposByHostIdentity.set(getRepoHostIdentity(repo), repo)
      }
    }
    return [...reposByHostIdentity.values()]
  }, [
    fallbackHostId,
    navigation.neededSectionIds,
    model.repos,
    model.settingsProjectHostSelection,
    model.settingsProjectList,
    model.settingsProjectSetupSelection
  ])

  return {
    runtimeTarget,
    windowsTerminalCapabilities,
    localWindowsRuntimeCapabilities,
    runtimeWslSupportedPlatform,
    localWslSupportedPlatform,
    terminalWindowsShellCapabilities,
    offersWslDefaultShell,
    neededRepos
  }
}

export type SettingsTerminalModel = ReturnType<typeof useSettingsTerminalModel>
