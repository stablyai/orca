import type { BrowserWindow } from 'electron'
import type { AgentStatusPayload } from '../../shared/agent-status/contracts/agent-status-types'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../shared/window-ownership/window-claims'
import { installBotWindowTitleNeedsYouSync } from './bot-window-title-needs-you'
import { mainI18n, translateMain } from '../i18n/main-i18n'
import {
  savedWorkspaceCatalog,
  WORKTREE_METADATA_DOMAINS
} from '../persistence/profile-save-domains'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { mainProcessState } from '../startup/main-process-state'
import { isWorkspaceSessionDomain } from '../persistence/workspace-session-domains'
import { appWindowByKey, fullAppWindows, onAppWindowsChanged } from './app-window-registry'
import { ownerOfTab } from './app-window-routing'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'

export type WindowTitleStatusLevel = 'idle' | 'working' | 'attention'

const ATTENTION_GLYPH = '●'
const WORKING_GLYPH = '◌'

export function classifyAgentPayloadTitleStatus(payload: {
  readonly state: AgentStatusPayload['state']
  readonly mainAgent?: AgentStatusPayload['mainAgent'] | { readonly outcome?: string }
}): Exclude<WindowTitleStatusLevel, 'idle'> | null {
  if (
    payload.state === 'waiting' ||
    payload.state === 'blocked' ||
    (payload.state === 'done' && payload.mainAgent?.outcome === 'failure')
  ) {
    return 'attention'
  }
  return payload.state === 'working' ? 'working' : null
}

export const formatWindowTitleWithStatus = (
  baseTitle: string,
  level: WindowTitleStatusLevel
): string =>
  level === 'attention'
    ? `${ATTENTION_GLYPH} ${baseTitle}`
    : level === 'working'
      ? `${WORKING_GLYPH} ${baseTitle}`
      : baseTitle

export type WindowTitleStatusPorts = {
  /** The window drawing a pane: its tab's, which in a split workspace may be a tab window (R4). */
  readonly ownerOf: (ws: WorkspaceIdentity, paneKey?: string) => string
  readonly listFullWindowKeys: () => readonly string[]
  readonly getBaseTitle: (windowKey: string) => string
  /** Optional single-scan batch resolver used on ownership/rename/language invalidation. */
  readonly getAllBaseTitles?: () => ReadonlyMap<string, string>
  readonly setWindowTitle: (windowKey: string, title: string) => void
}

type TrackedPaneStatus = {
  readonly ws: WorkspaceIdentity
  readonly level: Exclude<WindowTitleStatusLevel, 'idle'>
  readonly secondaryOnly?: boolean
}

function higherTitleStatus(
  current: WindowTitleStatusLevel | undefined,
  incoming: Exclude<WindowTitleStatusLevel, 'idle'>
): Exclude<WindowTitleStatusLevel, 'idle'> {
  return current === 'attention' || incoming === 'attention' ? 'attention' : 'working'
}

/**
 * Tracks active non-idle agent panes and prefixes each full window's OS title with a status glyph
 * ("● acme-api — Orca" for needs-attention, "◌ acme-api — Orca" for working) routed by ownerOf (W25).
 * Base titles are cached per window so agent status transitions are O(1) with zero row scans.
 */
export class WindowTitleStatusCoordinator {
  private readonly paneStatusByKey = new Map<string, TrackedPaneStatus>()
  private readonly baseTitleByWindowKey = new Map<string, string>()
  private readonly lastAppliedTitleByWindowKey = new Map<string, string>()

  constructor(private readonly ports: WindowTitleStatusPorts) {}

  recordPaneStatus(
    paneKey: string,
    ws: WorkspaceIdentity,
    level: Exclude<WindowTitleStatusLevel, 'idle'> | null,
    options?: { readonly secondaryOnly?: boolean }
  ): void {
    const previous = this.paneStatusByKey.get(paneKey)
    if (level === null) {
      if (!previous) {
        return
      }
      this.paneStatusByKey.delete(paneKey)
      this.syncWindowTitle(this.ports.ownerOf(previous.ws, paneKey))
      return
    }
    const secondaryOnly = options?.secondaryOnly === true
    if (
      previous?.ws === ws &&
      previous.level === level &&
      !!previous.secondaryOnly === secondaryOnly
    ) {
      return
    }
    this.paneStatusByKey.set(paneKey, secondaryOnly ? { ws, level, secondaryOnly } : { ws, level })
    const nextOwner = this.ports.ownerOf(ws, paneKey)
    const prevOwner =
      previous && previous.ws !== ws ? this.ports.ownerOf(previous.ws, paneKey) : nextOwner
    if (prevOwner !== nextOwner) {
      this.syncWindowTitle(prevOwner)
    }
    this.syncWindowTitle(nextOwner)
  }

  clearPaneStatus(paneKey: string): void {
    const previous = this.paneStatusByKey.get(paneKey)
    if (!previous) {
      return
    }
    this.paneStatusByKey.delete(paneKey)
    this.syncWindowTitle(this.ports.ownerOf(previous.ws, paneKey))
  }

  forgetWindow(windowKey: string): void {
    this.baseTitleByWindowKey.delete(windowKey)
    this.lastAppliedTitleByWindowKey.delete(windowKey)
  }

  /** Clear cached base titles (ownership change, rename, or locale switch) and re-sync all windows. */
  invalidateBaseTitles(): void {
    this.baseTitleByWindowKey.clear()
    if (this.ports.getAllBaseTitles) {
      for (const [windowKey, title] of this.ports.getAllBaseTitles()) {
        this.baseTitleByWindowKey.set(windowKey, title)
      }
    }
    this.syncAllWindowTitles()
  }

  syncAllWindowTitles(): void {
    const levelByWindowKey = new Map<string, Exclude<WindowTitleStatusLevel, 'idle'>>()
    for (const [paneKey, entry] of this.paneStatusByKey) {
      const ownerKey = this.ports.ownerOf(entry.ws, paneKey)
      if (entry.secondaryOnly && ownerKey === MAIN_WINDOW_KEY) {
        continue
      }
      levelByWindowKey.set(ownerKey, higherTitleStatus(levelByWindowKey.get(ownerKey), entry.level))
    }
    const liveKeys = new Set(this.ports.listFullWindowKeys())
    for (const staleKey of this.lastAppliedTitleByWindowKey.keys()) {
      if (!liveKeys.has(staleKey)) {
        this.lastAppliedTitleByWindowKey.delete(staleKey)
        this.baseTitleByWindowKey.delete(staleKey)
      }
    }
    for (const windowKey of liveKeys) {
      this.applyTitle(windowKey, levelByWindowKey.get(windowKey) ?? 'idle')
    }
  }

  syncWindowTitle(windowKey: string): void {
    let level: WindowTitleStatusLevel = 'idle'
    for (const [paneKey, entry] of this.paneStatusByKey) {
      if (entry.secondaryOnly && windowKey === MAIN_WINDOW_KEY) {
        continue
      }
      if (this.ports.ownerOf(entry.ws, paneKey) !== windowKey) {
        continue
      }
      level = higherTitleStatus(level, entry.level)
      if (level === 'attention') {
        break
      }
    }
    this.applyTitle(windowKey, level)
  }

  private resolveCachedBaseTitle(windowKey: string): string {
    const cached = this.baseTitleByWindowKey.get(windowKey)
    if (cached !== undefined) {
      return cached
    }
    const resolved = this.ports.getBaseTitle(windowKey)
    this.baseTitleByWindowKey.set(windowKey, resolved)
    return resolved
  }

  private applyTitle(windowKey: string, level: WindowTitleStatusLevel): void {
    const nextTitle = formatWindowTitleWithStatus(this.resolveCachedBaseTitle(windowKey), level)
    if (this.lastAppliedTitleByWindowKey.get(windowKey) === nextTitle) {
      return
    }
    this.lastAppliedTitleByWindowKey.set(windowKey, nextTitle)
    this.ports.setWindowTitle(windowKey, nextTitle)
  }
}

let activeCoordinator: WindowTitleStatusCoordinator | null = null

function isAgentStatusState(value: unknown): value is AgentStatusPayload['state'] {
  return value === 'working' || value === 'blocked' || value === 'waiting' || value === 'done'
}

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

export function installWindowTitleStatusSync(runtime: OrcaRuntimeService): { dispose(): void } {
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
      formatFullWindowBaseTitle(windowKey, runtime.windowOwnership.describeWindowTitle(windowKey)),
    getAllBaseTitles: () => {
      const titles = new Map<string, string>([[MAIN_WINDOW_KEY, 'Orca']])
      for (const [windowKey, ownedTitle] of runtime.windowOwnership.describeAllWindowTitles()) {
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

  const botNeedsYouSync = installBotWindowTitleNeedsYouSync(runtime, coordinator)
  const unsubscribeOwnership = runtime.windowOwnership.onStateChanged(() => {
    botNeedsYouSync.syncOnOwnershipChanged()
    coordinator.invalidateBaseTitles()
  })
  const unsubscribeStore = mainProcessState.store?.onStateWritten((domains, options) => {
    if (
      !runtime.windowOwnership.hasSecondaryClaims() ||
      options?.onlyExternalConversationLinks === true
    ) {
      return
    }
    if (
      savedWorkspaceCatalog(domains) ||
      WORKTREE_METADATA_DOMAINS.some((domain) => domains?.includes(domain)) ||
      (runtime.windowOwnership.groups.hasTabWindows() && domains?.some(isWorkspaceSessionDomain))
    ) {
      coordinator.invalidateBaseTitles()
    }
  })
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
    dispose: () => {
      if (activeCoordinator === coordinator) {
        activeCoordinator = null
      }
      botNeedsYouSync.dispose()
      unsubscribeOwnership()
      unsubscribeStore?.()
      unsubscribeWindows()
      mainI18n.off('languageChanged', onLanguageChanged)
    }
  }
}
