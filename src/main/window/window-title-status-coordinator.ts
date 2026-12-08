import type { AgentStatusPayload } from '../../shared/agent-status/contracts/agent-status-types'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../shared/window-ownership/window-claims'
import {
  savedWorkspaceCatalog,
  WORKTREE_METADATA_DOMAINS
} from '../persistence/profile-save-domains'
import type { StateWriteOptions } from '../persistence/loading-store/profile-writing/write-scheduling'
import { isWorkspaceSessionDomain } from '../persistence/workspace-session-domains'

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

export function shouldInvalidateWindowBaseTitles(
  domains: readonly string[] | undefined,
  options: StateWriteOptions | undefined,
  hasTabWindows: boolean
): boolean {
  if (options?.onlyExternalConversationLinks === true) {
    return false
  }
  if (savedWorkspaceCatalog(domains)) {
    return true
  }
  if (hasTabWindows && domains?.some(isWorkspaceSessionDomain)) {
    return true
  }
  if (
    options?.preservesWindowTitleFields !== true &&
    WORKTREE_METADATA_DOMAINS.some((domain) => domains?.includes(domain))
  ) {
    return true
  }
  return false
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
  private baseTitleInvalidationQueued = false
  private disposed = false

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
    this.baseTitleInvalidationQueued = false
    this.baseTitleByWindowKey.clear()
    if (this.ports.getAllBaseTitles) {
      for (const [windowKey, title] of this.ports.getAllBaseTitles()) {
        this.baseTitleByWindowKey.set(windowKey, title)
      }
    }
    this.syncAllWindowTitles()
  }

  /** Coalesce burst store writes in the same turn into a single base-title catalog scan. */
  scheduleInvalidateBaseTitles(): void {
    if (this.disposed || this.baseTitleInvalidationQueued) {
      return
    }
    this.baseTitleInvalidationQueued = true
    queueMicrotask(() => {
      if (this.disposed || !this.baseTitleInvalidationQueued) {
        return
      }
      this.invalidateBaseTitles()
    })
  }

  dispose(): void {
    this.disposed = true
    this.baseTitleInvalidationQueued = false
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
