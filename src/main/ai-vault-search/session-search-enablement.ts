import { changedAiVaultSearchSettings } from '../../shared/ai-vault/search/ai-vault-search-settings'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { updateSessionSearchInService } from '../ai-vault/scan-service/session-scanner-service-spawn'
import { createChildSessionSearchService } from './session-search-child-service'
import { installSessionSearchPolicySource } from './session-search-policy'
import {
  installSessionSearchScopeCatalogSource,
  type SessionSearchScopeCatalogSource
} from './scope/session-search-scope-catalog'
import { setSessionSearchService } from './session-search-service-registry'
import {
  installSessionSearchDataRoot,
  sessionSearchServiceInit
} from './session-search-service-init'
import { isSqliteAvailable } from '../sqlite/sync-database'
let installed = false

/** Register even when disabled so callers distinguish denied consent from an unsupported host. */
export function installChildSessionSearchService(args: {
  dataRoot: string
  getSettings: () => Pick<GlobalSettings, 'aiVaultSearch'>
  /** How a Workspace or Project scope becomes this host's own paths. */
  getScopeCatalog?: SessionSearchScopeCatalogSource
  /** Defer initial child-process policy push past first window paint on desktop. */
  scheduleInitialPolicyPush?: (task: () => void) => void
}): { dispose(): void } | null {
  if (!isSqliteAvailable()) {
    return null
  }
  installed = true
  installSessionSearchDataRoot(args.dataRoot)
  installSessionSearchPolicySource(args.getSettings)
  installSessionSearchScopeCatalogSource(args.getScopeCatalog ?? null)
  setSessionSearchService(createChildSessionSearchService())
  const runInitialPush = (): void => {
    if (installed) {
      pushSessionSearchPolicy()
    }
  }
  if (args.scheduleInitialPolicyPush) {
    args.scheduleInitialPolicyPush(runInitialPush)
  } else {
    runInitialPush()
  }
  return {
    dispose: () => {
      installed = false
      installSessionSearchScopeCatalogSource(null)
    }
  }
}

export function applySessionSearchSettingsChange(
  before: Pick<GlobalSettings, 'aiVaultSearch'>,
  after: Pick<GlobalSettings, 'aiVaultSearch'>
): void {
  if (!changedAiVaultSearchSettings(before, after)) {
    return
  }
  if (installed) {
    pushSessionSearchPolicy()
  }
}

function pushSessionSearchPolicy(): void {
  const init = sessionSearchServiceInit()
  if (init) {
    updateSessionSearchInService(init)
  }
}
