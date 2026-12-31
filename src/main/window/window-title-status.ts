import type { BrowserWindow } from 'electron'
import { isAgentStatusState } from '#shared/agent-status/contracts/agent-status-types'
import { MAIN_WINDOW_KEY, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import { installBotWindowTitleNeedsYouSync } from './bot-window-title-needs-you'
import { mainI18n, translateMain } from '../i18n/main-i18n'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { mainProcessState } from '../startup/main-process-state'
import { getRuntimeEnvironmentRegistryRoot } from '../runtime/environments/catalog/runtime-environment-registry-root'
import { appWindowByKey, fullAppWindows, onAppWindowsChanged } from './app-window-registry'
import { ownerOfTab } from './app-window-routing'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  WindowTitleStatusCoordinator,
  classifyAgentPayloadTitleStatus,
  shouldInvalidateWindowBaseTitles
} from './window-title-status-coordinator'

export { WindowTitleStatusCoordinator }

let activeCoordinator: WindowTitleStatusCoordinator | null = null

export function notifyWindowTitleAgentStatusEvent(
  event: Record<string, unknown>,
  ws: WorkspaceIdentity | null,
  options?: { readonly secondaryOnly?: boolean }
): void {
  if (
    !ws ||
    typeof event.paneKey !== 'string' ||
    !isAgentStatusState(event.state) ||
    event.restoredUnconfirmed === true ||
    event.programStatusOnly === true ||
    event.waitReasonOnly === true ||
    event.identityOnly === true
  ) {
    return
  }
  const outcome =
    typeof event.mainAgent === 'object' && event.mainAgent !== null && 'outcome' in event.mainAgent
      ? event.mainAgent.outcome
      : undefined
  const level = classifyAgentPayloadTitleStatus({
    state: event.state,
    ...(outcome === 'failure' ? { mainAgent: { outcome: 'failure' } } : {})
  })
  activeCoordinator?.recordPaneStatus(event.paneKey, ws, level, options)
}

export const clearWindowTitleAgentStatus = (paneKey: string): void =>
  activeCoordinator?.clearPaneStatus(paneKey)

const formatFullWindowBaseTitle = (windowKey: string, ownedTitle: string): string =>
  windowKey === MAIN_WINDOW_KEY || !ownedTitle || ownedTitle === windowKey
    ? 'Orca'
    : translateMain('menu.windowTitleFormat', '{{title}} — Orca', { title: ownedTitle })

export type WindowTitleSource = {
  describeWindowTitle(windowKey: string): string
  describeAllWindowTitles(): ReadonlyMap<string, string>
}

export function installWindowTitleCoordinator(source: WindowTitleSource): {
  readonly coordinator: WindowTitleStatusCoordinator
  dispose(): void
} {
  const guardedTitleWindows = new WeakSet<BrowserWindow>()
  const preventHtmlTitleOverwrite = (window: BrowserWindow): void => {
    if (window.isDestroyed() || guardedTitleWindows.has(window)) {
      return
    }
    guardedTitleWindows.add(window)
    window.on('page-title-updated', (event) => event.preventDefault())
  }

  const coordinator = new WindowTitleStatusCoordinator({
    ownerOf: (ws, paneKey) => ownerOfTab(ws, paneKey ? parsePaneKey(paneKey)?.tabId : undefined),
    listFullWindowKeys: () => fullAppWindows().map((entry) => entry.windowKey),
    getBaseTitle: (windowKey) =>
      formatFullWindowBaseTitle(windowKey, source.describeWindowTitle(windowKey)),
    getAllBaseTitles: () => {
      const titles = new Map<string, string>([[MAIN_WINDOW_KEY, 'Orca']])
      for (const [windowKey, ownedTitle] of source.describeAllWindowTitles()) {
        titles.set(windowKey, formatFullWindowBaseTitle(windowKey, ownedTitle))
      }
      return titles
    },
    setWindowTitle: (windowKey, title) => {
      const entry = appWindowByKey(windowKey)
      if (!entry || entry.window.isDestroyed()) {
        return
      }
      preventHtmlTitleOverwrite(entry.window)
      try {
        entry.window.setTitle(title)
      } catch {
        // Ignore disposed windows during shutdown.
      }
    }
  })
  activeCoordinator = coordinator

  for (const entry of fullAppWindows()) {
    preventHtmlTitleOverwrite(entry.window)
  }
  coordinator.invalidateBaseTitles()

  const unsubscribeWindows = onAppWindowsChanged((event) => {
    if (event.entry.trust !== 'full') {
      return
    }
    if (event.type === 'unregistered') {
      coordinator.forgetWindow(event.entry.windowKey)
    } else if (event.type === 'registered') {
      preventHtmlTitleOverwrite(event.entry.window)
      coordinator.forgetWindow(event.entry.windowKey)
      coordinator.syncWindowTitle(event.entry.windowKey)
    }
  })
  const onLanguageChanged = (): void => coordinator.invalidateBaseTitles()
  mainI18n.on('languageChanged', onLanguageChanged)

  return {
    coordinator,
    dispose: () => {
      if (activeCoordinator === coordinator) {
        activeCoordinator = null
      }
      unsubscribeWindows()
      mainI18n.off('languageChanged', onLanguageChanged)
    }
  }
}

export function installWindowTitleStatusSync(runtime: OrcaRuntimeService): { dispose(): void } {
  const { windowOwnership } = runtime.parts.window
  const core = installWindowTitleCoordinator(windowOwnership)
  const { coordinator } = core

  const botNeedsYouSync = installBotWindowTitleNeedsYouSync(runtime, coordinator)
  const stopEnvironmentNames = runtime.parts.window.environmentTitleNames.watch(
    getRuntimeEnvironmentRegistryRoot(),
    () => coordinator.invalidateBaseTitles()
  )
  const unsubscribeOwnership = windowOwnership.onStateChanged(() => {
    botNeedsYouSync.syncOnOwnershipChanged()
    coordinator.invalidateBaseTitles()
    runtime.parts.window.environmentTitleNames.refresh()
  })
  const unsubscribeStore = mainProcessState.store?.onStateWritten((domains, options) => {
    if (
      !windowOwnership.hasSecondaryClaims() ||
      !shouldInvalidateWindowBaseTitles(domains, options, windowOwnership.groups.hasTabWindows())
    ) {
      return
    }
    coordinator.invalidateBaseTitles()
  })
  const unsubscribeSettings = mainProcessState.store?.onSettingsChanged((updates) => {
    if ('hostSettingOverrides' in updates && windowOwnership.hasSecondaryClaims()) {
      coordinator.invalidateBaseTitles()
    }
  })

  return {
    dispose: () => {
      botNeedsYouSync.dispose()
      stopEnvironmentNames()
      unsubscribeOwnership()
      unsubscribeStore?.()
      unsubscribeSettings?.()
      core.dispose()
    }
  }
}
