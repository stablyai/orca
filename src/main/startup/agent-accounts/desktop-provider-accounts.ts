import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../shared/status-bar/status-bar-defaults'
import { isStatusBarUsageProvider } from '../../../shared/status-bar/status-bar-usage-format'
import { isClaudeUsageEnabled } from '../../providers/accounts/claude-usage-eligibility'
import { hasProviderState } from './provider-state-preflight'
import { ClaudeProfileEnvironment } from '../../claude-accounts/profiles/routing/claude-profile-environment'
import { ClaudeObservedConfigDirs } from '../../claude-accounts/profiles/routing/claude-observed-config-dirs'
import {
  installClaudeObservedConfigDirs,
  installClaudeProfileEnvironment,
  readyClaudeProfileEnvironment
} from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { setDesktopClaudeSkillHome } from '../../skills/providers/desktop-claude-skill-home'
import { claudeStatusLineTarget } from '../../agent-hooks/observations/claude-statusline-target'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import {
  affectsAccountCatalog,
  observeProviderAccountSettings
} from '../../providers/accounts/provider-account-settings'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../codex/configuration/homes/codex-home-paths'
import { hasCustomCodexHomeOverride } from '../../codex/configuration/homes/codex-real-home-path'
import { mayHaveShellCodexHome } from '../../codex/configuration/homes/shell-codex-home-preflight'
import { loadCodexPtyRecorder } from '../pty-startup/main-process-pty-startup'
import type { PrepareClaudeAuth } from '../../ipc/pty/host-env/types'
import type { Store } from '../../persistence/loading-store/store'
import type { createDesktopProviderAccountServices } from '../../providers/accounts/desktop-provider-account-services'
import { createDesktopStatusBarVisibilitySource } from '../../window/window-list/window-status-bar-visibility'

type Services = ReturnType<typeof createDesktopProviderAccountServices> & {
  recordSpawn: Awaited<ReturnType<typeof loadCodexPtyRecorder>>
}
type Listener = (services: Services) => void
export type DesktopProviderAccounts = ReturnType<typeof createDesktopProviderAccounts>

function historySource(settings: GlobalSettings): string {
  return `${settings.codexSessionSourceHome?.host ?? ''}\0${settings.codexShareHistoryAcrossAccounts}`
}

export function createDesktopProviderAccounts(store: Store, isQuitting: () => boolean) {
  let services: Services | undefined
  let pending: Promise<Services> | undefined
  let queuedSettings: Partial<GlobalSettings> | undefined
  let disposed = false
  const stopped = () => disposed || isQuitting()
  const earlyExits = new BoundedMap<string, { sequence: number; at: number }>({ maxEntries: 256 })
  const listeners = new Set<Listener>()
  const statusBar = createDesktopStatusBarVisibilitySource()
  const ui = store.getUI()
  let visible = ui?.statusBarVisible !== false
  let items = ui?.statusBarItems
  const setStatusLine = (
    listener: Parameters<typeof agentHookServer.setClaudeStatusLineListener>[0]
  ) => agentHookServer.setClaudeStatusLineListener(listener)

  function loadProviderAccountServices(): Promise<Services> {
    if (stopped()) {
      return Promise.reject(new Error('Provider accounts are shutting down'))
    }
    return (pending ??= Promise.all([
      import('../../providers/accounts/desktop-provider-account-services'),
      loadCodexPtyRecorder()
    ])
      .then(([{ createDesktopProviderAccountServices }, recordSpawn]) => {
        if (stopped()) {
          throw new Error('Provider accounts are shutting down')
        }
        services = {
          ...createDesktopProviderAccountServices(store, stopped, statusBar, setStatusLine),
          recordSpawn
        }
        for (const [id, exit] of earlyExits.entries()) {
          services.migration.finishLaunch(id, exit.sequence, exit.at)
        }
        earlyExits.clear()
        stopUI()
        stopWindows()
        if (queuedSettings) {
          services.applySettings(queuedSettings, store.getSettings())
          queuedSettings = undefined
        }
        for (const listener of listeners) {
          listener(services)
        }
        listeners.clear()
        return services
      })
      .catch((error: unknown) => {
        coldClaudeSelections.length = 0
        queuedSettings = undefined
        pending = services && Promise.resolve(services)
        throw error
      }))
  }

  function whenLoaded(listener: Listener): () => void {
    if (services) {
      listener(services)
    } else {
      listeners.add(listener)
    }
    return () => listeners.delete(listener)
  }

  function onDemand(action?: Listener): void {
    if (stopped()) {
      return
    }
    if (services) {
      action?.(services)
      return
    }
    void loadProviderAccountServices()
      .then(action)
      .catch((error: unknown) => {
        if (!stopped()) {
          console.warn('[accounts] Failed to start provider services:', error)
        }
      })
  }

  // Only receipt revisions need intermediate selections. Services start on the latest target.
  const coldClaudeSelections: { settings: GlobalSettings; revision: number }[] = []
  let claudeSelectionRevision = 0

  function acceptsClaudeUsage(settings: GlobalSettings): boolean {
    const shown =
      statusBar.isAnyVisible(visible) && (items ?? DEFAULT_STATUS_BAR_ITEMS).includes('claude')
    return isClaudeUsageEnabled(settings, shown)
  }

  function retireDisabledReceipts(settings?: GlobalSettings): void {
    if (coldClaudeSelections.length && !acceptsClaudeUsage(settings ?? store.getSettings())) {
      coldClaudeSelections.length = 0
      claudeSelectionRevision++
    }
  }

  function captureSelection(settings: GlobalSettings) {
    const selection = { settings, revision: claudeSelectionRevision }
    coldClaudeSelections.push(selection)
    return selection
  }

  setStatusLine((event) => {
    const source = claudeStatusLineTarget(event.paneKey)
    const settings = store.getSettings()
    if (!source || stopped() || !acceptsClaudeUsage(settings)) {
      return
    }
    const selection = coldClaudeSelections.at(-1) ?? captureSelection(settings)
    onDemand(({ rateLimits }) => {
      let previous: string | undefined
      for (const entry of coldClaudeSelections) {
        const key = rateLimits.claudeSelectionKey(entry.settings)
        if (previous !== undefined && previous !== key) {
          claudeSelectionRevision++
        }
        previous = key
        entry.revision = claudeSelectionRevision
      }
      coldClaudeSelections.length = 0
      if (selection.revision === claudeSelectionRevision) {
        rateLimits.ingestLiveClaudeRateLimits(event, source)
      }
    })
  })
  let source = historySource(store.getSettings())
  const stopSettings = observeProviderAccountSettings(store, (updates, settings) => {
    retireDisabledReceipts(settings)
    const runtimeChanged =
      'localAccountRuntime' in updates ||
      'localAccountWslDistro' in updates ||
      'localWindowsRuntimeDefault' in updates
    if (
      coldClaudeSelections.length &&
      ('activeClaudeManagedAccountId' in updates ||
        'activeClaudeManagedAccountIdsByRuntime' in updates ||
        runtimeChanged)
    ) {
      captureSelection(settings)
    }
    const next = historySource(settings)
    if (next !== source) {
      source = next
      onDemand(({ codexRuntimeHome }) =>
        codexRuntimeHome.importCodexHistoryInBackground({ settingChanged: true })
      )
    }
    if (services) {
      services.applySettings(updates, settings)
    } else if (
      affectsAccountCatalog(updates) ||
      updates.automaticAccountSwitching ||
      'claudeOAuthUsageEnabled' in updates ||
      'geminiCliOAuthEnabled' in updates ||
      'opencodeSessionCookie' in updates ||
      'opencodeWorkspaceId' in updates ||
      'minimaxGroupId' in updates ||
      'minimaxEndpoint' in updates ||
      'minimaxUsageModels' in updates ||
      'zcodePlanSite' in updates ||
      runtimeChanged
    ) {
      queuedSettings = { ...queuedSettings, ...updates }
      onDemand()
    }
  })
  const watchesUsage = () =>
    store.getOnboarding().closedAt !== null &&
    statusBar.isAnyVisible(visible) &&
    (items ?? DEFAULT_STATUS_BAR_ITEMS).some(isStatusBarUsageProvider)
  const checkVisibility = () => {
    retireDisabledReceipts()
    if (watchesUsage()) {
      onDemand()
    }
  }
  const stopWindows = statusBar.onChanged(checkVisibility)
  const stopUI = store.onUIChanged((next) => {
    visible = next?.statusBarVisible !== false
    items = next?.statusBarItems
    checkVisibility()
  })

  const prepareClaudeAuth: PrepareClaudeAuth = async (target) =>
    (await loadProviderAccountServices()).claudeRuntimeAuth.prepareForClaudeLaunch(target)

  return {
    load: loadProviderAccountServices,
    prepareClaudeAuth,
    canProbeSystemHome: () =>
      !pending && !store.getSettings().codexManagedAccounts.length && !hasCustomCodexHomeOverride(),
    onCodexHomePtySpawned(args: Parameters<Services['recordSpawn']>[2]) {
      onDemand(({ recordSpawn, migration, codexRuntimeHome }) =>
        recordSpawn(migration, codexRuntimeHome, args)
      )
    },
    onPtyExit(id: string, sequence: number) {
      // A quit confirmation can be vetoed. Always release an existing migration lease.
      if (services) {
        services.migration.finishLaunch(id, sequence)
      } else if (!disposed) {
        // Materialized adoption may still be waiting for PTY startup before its first load.
        earlyExits.set(id, { sequence, at: Date.now() })
      }
    },
    whenLoaded,
    get current() {
      return services
    },
    async initialize(userData: string) {
      installClaudeProfileEnvironment(
        new ClaudeProfileEnvironment({ dataRoot: userData }),
        async () => (await loadProviderAccountServices()).claudeRuntimeAuth.router
      )
      setDesktopClaudeSkillHome(async () =>
        (await readyClaudeProfileEnvironment())?.systemDefaultHome()
      )
      installClaudeObservedConfigDirs(
        new ClaudeObservedConfigDirs(userData, () => store.getSettings())
      )
      const settings = store.getSettings()
      if (
        settings.claudeManagedAccounts.length ||
        settings.codexManagedAccounts.length ||
        settings.codexSessionSourceHome?.host ||
        settings.codexShareHistoryAcrossAccounts ||
        settings.automaticAccountSwitching ||
        settings.geminiCliOAuthEnabled ||
        settings.opencodeSessionCookie ||
        watchesUsage() ||
        hasCustomCodexHomeOverride() ||
        (
          await Promise.all([
            hasProviderState(userData),
            mayHaveShellCodexHome(settings.agentDefaultEnv?.codex)
          ])
        ).some(Boolean)
      ) {
        await loadProviderAccountServices()
      }
    },
    // Before first use there is no managed selection. Catalog and hook reads must stay side-effect free.
    launchHome(launchEnv?: NodeJS.ProcessEnv) {
      if (services) {
        return services.codexRuntimeHome.resolveHostCodexHomePathForLaunchReadOnly(launchEnv)
      }
      return hasCustomCodexHomeOverride(launchEnv) ? resolveOrcaManagedCodexHomePath() : null
    },
    discoveryHomes() {
      if (services) {
        return services.codexRuntimeHome.getHostCodexHomePathsForSessionDiscovery()
      }
      return hasCustomCodexHomeOverride()
        ? [resolveOrcaManagedCodexHomePath()]
        : [resolveOrcaManagedCodexHomePath(), getSystemCodexHomePath()]
    },
    dispose() {
      disposed = true
      earlyExits.clear()
      stopSettings()
      setDesktopClaudeSkillHome(undefined)
      installClaudeProfileEnvironment(undefined)
      installClaudeObservedConfigDirs(undefined)
      services?.stopUsagePolicySync()
      stopUI()
      stopWindows()
      setStatusLine(null)
      listeners.clear()
    }
  }
}
