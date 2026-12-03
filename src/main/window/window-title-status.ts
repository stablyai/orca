import type { BrowserWindow } from 'electron'
import type { AgentStatusPayload } from '../../shared/agent-status/contracts/agent-status-types'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../shared/window-ownership/window-claims'
import { mainI18n, translateMain } from '../i18n/main-i18n'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { appWindowByKey, fullAppWindows, onAppWindowsChanged } from './app-window-registry'
import { ownerOf } from './app-window-routing'

export type WindowTitleStatusLevel = 'attention' | 'working' | 'idle'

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
  if (payload.state === 'working') {
    return 'working'
  }
  return null
}

export function formatWindowTitleWithStatus(
  baseTitle: string,
  level: WindowTitleStatusLevel
): string {
  if (level === 'attention') {
    return `${ATTENTION_GLYPH} ${baseTitle}`
  }
  if (level === 'working') {
    return `${WORKING_GLYPH} ${baseTitle}`
  }
  return baseTitle
}

export type WindowTitleStatusPorts = {
  readonly ownerOf: (ws: WorkspaceIdentity) => string
  readonly listFullWindowKeys: () => readonly string[]
  readonly getBaseTitle: (windowKey: string) => string
  readonly setWindowTitle: (windowKey: string, title: string) => void
}

type TrackedPaneStatus = {
  readonly ws: WorkspaceIdentity
  readonly level: Exclude<WindowTitleStatusLevel, 'idle'>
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
 * O(1) no-op on repeated status pings that do not change a pane's level or workspace.
 */
export class WindowTitleStatusCoordinator {
  private readonly paneStatusByKey = new Map<string, TrackedPaneStatus>()
  private readonly lastAppliedTitleByWindowKey = new Map<string, string>()

  constructor(private readonly ports: WindowTitleStatusPorts) {}

  recordPaneStatus(
    paneKey: string,
    ws: WorkspaceIdentity,
    level: Exclude<WindowTitleStatusLevel, 'idle'> | null
  ): void {
    const previous = this.paneStatusByKey.get(paneKey)
    if (level === null) {
      if (!previous) {
        return
      }
      this.paneStatusByKey.delete(paneKey)
      this.syncWindowTitle(this.ports.ownerOf(previous.ws))
      return
    }
    if (previous && previous.ws === ws && previous.level === level) {
      return
    }
    this.paneStatusByKey.set(paneKey, { ws, level })
    const nextOwner = this.ports.ownerOf(ws)
    if (previous && previous.ws !== ws) {
      const prevOwner = this.ports.ownerOf(previous.ws)
      if (prevOwner !== nextOwner) {
        this.syncWindowTitle(prevOwner)
      }
    }
    this.syncWindowTitle(nextOwner)
  }

  clearPaneStatus(paneKey: string): void {
    const previous = this.paneStatusByKey.get(paneKey)
    if (!previous) {
      return
    }
    this.paneStatusByKey.delete(paneKey)
    this.syncWindowTitle(this.ports.ownerOf(previous.ws))
  }

  forgetWindow(windowKey: string): void {
    this.lastAppliedTitleByWindowKey.delete(windowKey)
  }

  syncAllWindowTitles(): void {
    const levelByWindowKey = new Map<string, Exclude<WindowTitleStatusLevel, 'idle'>>()
    for (const entry of this.paneStatusByKey.values()) {
      const ownerKey = this.ports.ownerOf(entry.ws)
      levelByWindowKey.set(ownerKey, higherTitleStatus(levelByWindowKey.get(ownerKey), entry.level))
    }
    const liveKeys = new Set(this.ports.listFullWindowKeys())
    for (const staleKey of this.lastAppliedTitleByWindowKey.keys()) {
      if (!liveKeys.has(staleKey)) {
        this.lastAppliedTitleByWindowKey.delete(staleKey)
      }
    }
    for (const windowKey of liveKeys) {
      this.applyTitle(windowKey, levelByWindowKey.get(windowKey) ?? 'idle')
    }
  }

  syncWindowTitle(windowKey: string): void {
    let level: WindowTitleStatusLevel = 'idle'
    for (const entry of this.paneStatusByKey.values()) {
      if (this.ports.ownerOf(entry.ws) !== windowKey) {
        continue
      }
      level = higherTitleStatus(level, entry.level)
      if (level === 'attention') {
        break
      }
    }
    this.applyTitle(windowKey, level)
  }

  private applyTitle(windowKey: string, level: WindowTitleStatusLevel): void {
    const nextTitle = formatWindowTitleWithStatus(this.ports.getBaseTitle(windowKey), level)
    if (this.lastAppliedTitleByWindowKey.get(windowKey) === nextTitle) {
      return
    }
    this.lastAppliedTitleByWindowKey.set(windowKey, nextTitle)
    this.ports.setWindowTitle(windowKey, nextTitle)
  }
}

let activeCoordinator: WindowTitleStatusCoordinator | null = null

export function notifyWindowTitleAgentStatus(params: {
  readonly paneKey: string
  readonly ws: WorkspaceIdentity
  readonly payload: Pick<AgentStatusPayload, 'state' | 'mainAgent'>
}): void {
  activeCoordinator?.recordPaneStatus(
    params.paneKey,
    params.ws,
    classifyAgentPayloadTitleStatus(params.payload)
  )
}

function isAgentStatusState(value: unknown): value is AgentStatusPayload['state'] {
  return value === 'working' || value === 'blocked' || value === 'waiting' || value === 'done'
}

export function notifyWindowTitleAgentStatusEvent(
  event: Record<string, unknown>,
  ws: WorkspaceIdentity | null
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
  const mainAgentOutcome =
    typeof event.mainAgent === 'object' &&
    event.mainAgent !== null &&
    'outcome' in event.mainAgent &&
    event.mainAgent.outcome === 'failure'
      ? ({ outcome: 'failure' } as const)
      : undefined
  activeCoordinator?.recordPaneStatus(
    event.paneKey,
    ws,
    classifyAgentPayloadTitleStatus({
      state: event.state,
      ...(mainAgentOutcome ? { mainAgent: mainAgentOutcome } : {})
    })
  )
}

export function clearWindowTitleAgentStatus(paneKey: string): void {
  activeCoordinator?.clearPaneStatus(paneKey)
}

function resolveFullWindowBaseTitle(runtime: OrcaRuntimeService, windowKey: string): string {
  if (windowKey === MAIN_WINDOW_KEY) {
    return 'Orca'
  }
  const primaryClaim = runtime.windowOwnership
    .claimsSnapshot()
    .claims.find((entry) => entry.windowKey === windowKey)?.claims[0]
  const described = primaryClaim
    ? runtime.windowOwnership.describeClaimTitle(primaryClaim)?.trim()
    : null
  if (!described) {
    return 'Orca'
  }
  return translateMain('menu.windowTitleFormat', '{{title}} — Orca', { title: described })
}

export function installWindowTitleStatusSync(runtime: OrcaRuntimeService): { dispose(): void } {
  const guardedTitleWindows = new WeakSet<BrowserWindow>()
  const preventHtmlTitleOverwrite = (window: BrowserWindow): void => {
    if (window.isDestroyed() || guardedTitleWindows.has(window)) {
      return
    }
    guardedTitleWindows.add(window)
    window.on('page-title-updated', (event) => {
      event.preventDefault()
    })
  }

  const coordinator = new WindowTitleStatusCoordinator({
    ownerOf,
    listFullWindowKeys: () => fullAppWindows().map((entry) => entry.windowKey),
    getBaseTitle: (windowKey) => resolveFullWindowBaseTitle(runtime, windowKey),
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
  coordinator.syncAllWindowTitles()

  const unsubscribeOwnership = runtime.windowOwnership.onStateChanged(() => {
    coordinator.syncAllWindowTitles()
  })
  const unsubscribeWindows = onAppWindowsChanged((event) => {
    if (event.entry.trust !== 'full') {
      return
    }
    if (event.type === 'registered') {
      preventHtmlTitleOverwrite(event.entry.window)
      coordinator.forgetWindow(event.entry.windowKey)
      coordinator.syncWindowTitle(event.entry.windowKey)
    } else if (event.type === 'unregistered') {
      coordinator.forgetWindow(event.entry.windowKey)
    }
  })
  const onLanguageChanged = (): void => {
    coordinator.syncAllWindowTitles()
  }
  mainI18n.on('languageChanged', onLanguageChanged)

  return {
    dispose: () => {
      if (activeCoordinator === coordinator) {
        activeCoordinator = null
      }
      unsubscribeOwnership()
      unsubscribeWindows()
      mainI18n.off('languageChanged', onLanguageChanged)
    }
  }
}
