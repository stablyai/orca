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
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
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
  const scopeFor = (choice: RuntimeClientTarget | null): SettingsHostScope => {
    const scope = resolveSettingsHostScope({
      choice: isWebClient ? null : choice,
      defaultEnvironmentId,
      savedEnvironmentIds: environments.map(({ id }) => id),
      catalogHydrated
    })
    if (isWebClient || scope.target.kind === 'local') {
      return scope
    }
    const saved = runtimeEnvironmentById(environments, scope.target.environmentId)
    const known = saved || catalogHydrated ? 'server' : 'unknown'
    return { ...scope, rows: saved && isWslHostRuntimeEnvironment(saved) ? 'wsl' : known }
  }
  const visited = scopeFor(visit.choice)
  const { rows } = visited
  // Only the catalog says whether the host has chat names of its own, so that link waits for it.
  const target =
    link && !link.hostScope && rows === 'unknown' && isChatNameRow(link.sectionId) ? null : link
  // Pending navigation owns the first frame, before its effect clears the target.
  const linked = target && linkedHost(target, rows)
  // Key by content so status-only catalog changes cannot restart host-scoped loads.
  const scopeKey = JSON.stringify(linked ? scopeFor(linked) : visited)
  const settingsHostScope = useMemo<SettingsHostScope>(() => JSON.parse(scopeKey), [scopeKey])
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
