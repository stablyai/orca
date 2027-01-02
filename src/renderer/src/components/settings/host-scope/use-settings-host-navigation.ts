import { useCallback, useState } from 'react'
import type { SettingsNavigationTarget } from '@/components/settings/navigation/settings-navigation-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { SettingsSearchEntry } from '../search/settings-search'
import { showsPickedHostRow, type PickedHostRows } from '../section-layout/SearchableSetting'
import { CHAT_NAME_AGENT_SECTION_ID, getChatNamingSearchEntry } from '../chat/chat-naming-search'
import { getChatSectionSearchEntries } from '../navigation/settings-navigation-interface-sections'

export function pickedHostRows(
  target: RuntimeClientTarget,
  environments: readonly PublicKnownRuntimeEnvironment[]
): PickedHostRows {
  if (target.kind === 'local') {
    return 'all'
  }
  const environment = runtimeEnvironmentById(environments, target.environmentId)
  return environment && isWslHostRuntimeEnvironment(environment) ? 'wsl-host' : 'host'
}

/** Whether the picked host's Chat & voice leaves this row out, so opening it means picking this computer. */
export function chatRowNeedsThisComputer(
  sectionId: string,
  /** Absent for the page itself. */
  row: Pick<SettingsSearchEntry, 'setting'> | undefined,
  rows: PickedHostRows
): boolean {
  return sectionId === 'voice'
    ? rows !== 'all'
    : sectionId === 'chat' && row !== undefined && !showsPickedHostRow(row, rows)
}

/** The host a link picks: its own, or this computer when the picked host's page leaves the row out. */
function settingsTargetHost(
  target: SettingsNavigationTarget,
  rows: PickedHostRows
): RuntimeClientTarget | null {
  if (target.hostScope) {
    return target.hostScope
  }
  const rowId = target.pane === 'chat' ? target.sectionId : undefined
  const row =
    rowId === CHAT_NAME_AGENT_SECTION_ID
      ? getChatNamingSearchEntry()
      : rowId && getChatSectionSearchEntries().find((entry) => entry.targetSectionId === rowId)
  return chatRowNeedsThisComputer(target.pane, row || undefined, rows)
    ? LOCAL_SETTINGS_HOST_SCOPE.target
    : null
}

/** A chat-scoped account view lasts only for this Settings visit. */
export function useSettingsHostNavigation(
  target: SettingsNavigationTarget | null,
  /** Shown until this visit picks a host. */
  defaultHost: RuntimeClientTarget
) {
  const [visit, setVisit] = useState<{
    choice: RuntimeClientTarget | null
    nativeAccounts: boolean
  }>({ choice: null, nativeAccounts: false })
  const rows = useAppStoreKey('runtimeEnvironments', (environments) =>
    pickedHostRows(visit.choice ?? defaultHost, environments)
  )
  const consumeSettingsNavigation = useCallback(
    (next: SettingsNavigationTarget) => {
      setVisit((previous) => ({
        choice: settingsTargetHost(next, rows) ?? previous.choice,
        nativeAccounts: next.pane === 'accounts' && next.intent === 'native-accounts'
      }))
    },
    [rows]
  )
  const releaseNativeAccounts = useCallback(() => {
    // An earlier location write cannot clear a later chat-scoped visit.
    setVisit((previous) => (previous === visit ? { ...previous, nativeAccounts: false } : previous))
  }, [visit])
  const setSettingsHostChoice = useCallback((choice: RuntimeClientTarget) => {
    setVisit({ choice, nativeAccounts: false })
  }, [])
  // Pending navigation owns the first frame, before its effect clears the target.
  return {
    settingsHostChoice: (target && settingsTargetHost(target, rows)) ?? visit.choice,
    nativeAccounts: target
      ? target.pane === 'accounts' && target.intent === 'native-accounts'
      : visit.nativeAccounts,
    consumeSettingsNavigation,
    releaseNativeAccounts,
    setSettingsHostChoice
  }
}
