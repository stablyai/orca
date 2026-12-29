/** Use descriptor recovery verbs; reconnect the failed runtime or SSH target, and route Update server to version management. */

import type { SettingsNavigationTarget } from '@/components/settings/navigation/settings-navigation-types'
import { connectRuntimeEnvironmentSshTarget } from '@/runtime/hosts/ssh/runtime-environment-ssh-state'
import type { AutomationHostCatalogEntry } from './automation-host-catalog-types'
import type { AutomationHostRecoveryAction } from './automation-host-status-descriptors'

export type AutomationHostRecoveryDeps = {
  /** Forces one fresh query for this host, bypassing TTL and retry cooldown. */
  retry: (entry: AutomationHostCatalogEntry) => void
  connectSshTarget: (targetId: string) => void
  connectRuntimeEnvironment: (environmentId: string) => void
  /** Defaults to the owning server's own `ssh.connect`. */
  connectRuntimeSshTarget?: (environmentId: string, targetId: string) => void
  openSettings: (target: SettingsNavigationTarget) => void
}

/** The Remote Orca Servers pane owns each runtime's version status and update action. */
function versionSettingsTarget(entry: AutomationHostCatalogEntry): SettingsNavigationTarget {
  if (entry.stableRef.authority.kind === 'runtime') {
    return {
      pane: 'servers',
      repoId: null,
      sectionId: entry.stableRef.authority.environmentId
    }
  }
  // Repair unregistered desktop SSH targets by re-adding them rather than updating the server.
  return { pane: entry.stableRef.selector.kind === 'ssh' ? 'ssh' : 'automations', repoId: null }
}

function defaultConnectRuntimeSshTarget(environmentId: string, targetId: string): void {
  void connectRuntimeEnvironmentSshTarget(environmentId, targetId).catch(() => {})
}

function reconnect(entry: AutomationHostCatalogEntry, deps: AutomationHostRecoveryDeps): void {
  const authority = entry.stableRef.authority
  // Authority first: an unreachable server cannot be asked to dial its own targets.
  if (authority.kind === 'runtime' && entry.authorityHealth === 'unavailable') {
    deps.connectRuntimeEnvironment(authority.environmentId)
    return
  }
  if (entry.stableRef.selector.kind === 'ssh') {
    // A server's SSH target lives in that server's registry; the desktop cannot dial it.
    if (authority.kind === 'runtime') {
      const connect = deps.connectRuntimeSshTarget ?? defaultConnectRuntimeSshTarget
      connect(authority.environmentId, entry.stableRef.selector.targetId)
      return
    }
    deps.connectSshTarget(entry.stableRef.selector.targetId)
    return
  }
  if (authority.kind === 'runtime') {
    deps.connectRuntimeEnvironment(authority.environmentId)
    return
  }
  // Desktop Self has no transport to dial, so the only honest fallback is to re-ask.
  deps.retry(entry)
}

export function runAutomationHostRecovery(
  action: AutomationHostRecoveryAction,
  entry: AutomationHostCatalogEntry | null,
  deps: AutomationHostRecoveryDeps
): void {
  if (!entry) {
    return
  }
  switch (action) {
    case 'retry':
      deps.retry(entry)
      return
    case 'reconnect':
      reconnect(entry, deps)
      return
    case 'update-server':
      deps.openSettings(versionSettingsTarget(entry))
  }
}
