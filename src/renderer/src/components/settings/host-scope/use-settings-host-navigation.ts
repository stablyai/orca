import { useCallback, useMemo, useState } from 'react'
import type { SettingsNavigationTarget } from '@/components/settings/navigation/settings-navigation-types'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  resolveSettingsHostScope,
  type SettingsHostScope
} from '@/runtime/hosts/selection/settings-host-scope'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { isChatNameRow, needsThisComputer } from './picked-host-rows'

function linkedHost(
  link: SettingsNavigationTarget,
  rows: SettingsHostScope['rows']
): RuntimeClientTarget | null {
  return (
    link.hostScope ??
    (needsThisComputer(link.pane, link.sectionId, rows) ? LOCAL_SETTINGS_HOST_SCOPE.target : null)
  )
}

/** Decides which computer Settings shows, and which of its rows. A chat-scoped account view lasts
 *  only for this Settings visit. */
export function useSettingsHostNavigation(args: {
  link: SettingsNavigationTarget | null
  defaultEnvironmentId: string | null
  environments: readonly PublicKnownRuntimeEnvironment[]
  catalogHydrated: boolean
  /** Web clients use their serving host, offer no host selection and show every row. */
  isWebClient: boolean
}) {
  const { link, defaultEnvironmentId, environments, catalogHydrated, isWebClient } = args
  const [visit, setVisit] = useState<{
    choice: RuntimeClientTarget | null
    nativeAccounts: boolean
  }>({ choice: null, nativeAccounts: false })
  // Key by IDs so status-only catalog changes cannot restart host-scoped loads.
  const savedIdsKey = environments.map(({ id }) => id).join('\n')
  const wslIdsKey = environments
    .filter(isWslHostRuntimeEnvironment)
    .map(({ id }) => id)
    .join('\n')
  const scopeFor = useCallback(
    (choice: RuntimeClientTarget | null): SettingsHostScope => {
      const savedEnvironmentIds = savedIdsKey.split('\n')
      const scope = resolveSettingsHostScope({
        choice: isWebClient ? null : choice,
        defaultEnvironmentId,
        savedEnvironmentIds,
        catalogHydrated
      })
      if (isWebClient || scope.target.kind === 'local') {
        return scope
      }
      const { environmentId } = scope.target
      const known = catalogHydrated || savedEnvironmentIds.includes(environmentId)
      const wsl = wslIdsKey.split('\n').includes(environmentId)
      return { ...scope, rows: wsl ? 'wsl' : known ? 'server' : 'unknown' }
    },
    [catalogHydrated, defaultEnvironmentId, isWebClient, savedIdsKey, wslIdsKey]
  )
  const { rows } = scopeFor(visit.choice)
  // Only the catalog says whether the host has chat names of its own, so that link waits for it.
  const target =
    link && !link.hostScope && rows === 'unknown' && isChatNameRow(link.sectionId) ? null : link
  // Pending navigation owns the first frame, before its effect clears the target.
  const choice = (target && linkedHost(target, rows)) ?? visit.choice
  const settingsHostScope = useMemo(() => scopeFor(choice), [choice, scopeFor])
  const consumeSettingsNavigation = useCallback(
    (next: SettingsNavigationTarget) => {
      setVisit((previous) => ({
        choice: linkedHost(next, rows) ?? previous.choice,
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
  return {
    settingsNavigationTarget: target,
    settingsHostScope,
    nativeAccounts: target
      ? target.pane === 'accounts' && target.intent === 'native-accounts'
      : visit.nativeAccounts,
    consumeSettingsNavigation,
    releaseNativeAccounts,
    setSettingsHostChoice
  }
}
