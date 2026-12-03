// Resolves which full window holds a workspace for terminal reveal routing.
// O1c wires its authoritative ownerWindow(ws): AppWindowEntry | null resolver here
// (bridging worktreeId -> WorkspaceIdentity once O1a introduces WorkspaceIdentity).
// Once installed, that resolver is final; the P3/view-report/fallback chain below is
// pre-O1 only and O1c deletes it along with bindCreatedPtyToRevealWindow (D11 bindPty).

import type { PtyRendererDelivery } from '../ipc/pty/session'
import {
  isPtyRendererWindowLive,
  resolvePtyHolderWindow,
  setPtyWindowHolder
} from '../ipc/pty/delivery/pty-window-holder'
import { appWindowByKey } from './app-window-registry'

/** Matches AppWindowEntry's window identity and delivery surface without requiring Electron types in tests. */
export type WorkspaceOwnerWindowEntry = {
  readonly windowKey: string
  readonly window: PtyRendererDelivery
}

// O1c adapts worktreeId: string -> WorkspaceIdentity and returns ownerWindow(ws): AppWindowEntry | null.
export type WorkspaceOwnerWindowResolver = (worktreeId: string) => WorkspaceOwnerWindowEntry | null

// Null-initialized wrapper avoids Rolldown no-op folding (STA-5661).
let workspaceOwnerWindowResolverImpl: WorkspaceOwnerWindowResolver | null = null

/** O1c registers its workspace -> AppWindowEntry ownership resolver here; once installed its answer is final. */
export function setWorkspaceOwnerWindowResolver(
  resolver: WorkspaceOwnerWindowResolver | null
): void {
  workspaceOwnerWindowResolverImpl = resolver
}

/** Maps an O1 windowKey to the numeric BrowserWindow id expected by viewOf/groupFor. */
export function windowIdForWindowKey(windowKey: string): number | null {
  return appWindowByKey(windowKey)?.window.id ?? null
}

export function resolveWorkspaceOwnerWindow(worktreeId: string): PtyRendererDelivery | null {
  const entry = workspaceOwnerWindowResolverImpl?.(worktreeId) ?? null
  return entry && isPtyRendererWindowLive(entry.window) ? entry.window : null
}

/** Numeric owner window id for viewOf/groupFor, or null when no live O1 owner window exists. */
export function resolveWorkspaceOwnerWindowId(worktreeId: string): number | null {
  const entry = workspaceOwnerWindowResolverImpl?.(worktreeId) ?? null
  if (!entry || !isPtyRendererWindowLive(entry.window)) {
    return null
  }
  return windowIdForWindowKey(entry.windowKey)
}

export type ResolveRevealTargetWindowArgs = {
  worktreeId: string
  ptyId?: string | null
  mainWindow: PtyRendererDelivery | null
  /** Live PTYs already registered in `worktreeId`, used to locate its holder via P3 before O1c lands. */
  listWorktreePtyIds?: (worktreeId: string) => readonly string[]
  /** Window id currently reporting `viewByWorkspace` for `worktreeId`, used before O1c lands. */
  reportingWindowId?: (worktreeId: string) => number | null
  /** Resolves a BrowserWindow.id to its live delivery window. */
  windowById?: (windowId: number) => PtyRendererDelivery | null
  /** Pre-O1 fallback live full window if `mainWindow` is closed. */
  fallbackFullWindow?: () => PtyRendererDelivery | null
}

function isSameWindow(a: PtyRendererDelivery | null, b: PtyRendererDelivery | null): boolean {
  return Boolean(a && b && (a === b || a.webContents === b.webContents))
}

/**
 * Resolves the window that should reveal a runtime-created terminal in `worktreeId`.
 * When O1's owner resolver is installed, its answer is final (O1 §5 & §6.2): null means
 * the owner window is closed (caller fails closed or re-creates main via O1), never another window.
 * Without an installed O1 resolver, falls back through pre-O1 heuristics (deleted in O1c).
 */
export function resolveRevealTargetWindow(
  args: ResolveRevealTargetWindowArgs
): PtyRendererDelivery | null {
  const { worktreeId, ptyId, mainWindow } = args

  // Final once installed: never fall through to another live window when O1 says the owner is absent.
  if (workspaceOwnerWindowResolverImpl !== null) {
    const entry = workspaceOwnerWindowResolverImpl(worktreeId)
    return entry && isPtyRendererWindowLive(entry.window) ? entry.window : null
  }

  // Pre-O1 fallback chain only; O1c deletes everything below once ownerWindow(ws) is always wired.
  const liveMain = isPtyRendererWindowLive(mainWindow) ? mainWindow : null

  const directHolder = ptyId ? resolvePtyHolderWindow(ptyId) : null
  const liveDirectHolder = isPtyRendererWindowLive(directHolder) ? directHolder : null
  if (liveDirectHolder && (!liveMain || !isSameWindow(liveDirectHolder, liveMain))) {
    return liveDirectHolder
  }

  if (args.listWorktreePtyIds) {
    for (const existingPtyId of args.listWorktreePtyIds(worktreeId)) {
      if (existingPtyId === ptyId) {
        continue
      }
      const holder = resolvePtyHolderWindow(existingPtyId)
      if (isPtyRendererWindowLive(holder) && (!liveMain || !isSameWindow(holder, liveMain))) {
        return holder
      }
    }
  }

  const reportedWindowId = args.reportingWindowId?.(worktreeId) ?? null
  if (reportedWindowId !== null) {
    const reported = args.windowById?.(reportedWindowId) ?? null
    if (isPtyRendererWindowLive(reported)) {
      return reported
    }
  }

  if (liveDirectHolder) {
    return liveDirectHolder
  }
  if (liveMain) {
    return liveMain
  }
  const fallback = args.fallbackFullWindow?.() ?? null
  return isPtyRendererWindowLive(fallback) ? fallback : null
}

// Pre-O1 reveal-time stand-in for D11's bindPty; O1c removes this rather than layering bindPty on top.
export function bindCreatedPtyToRevealWindow(
  ptyId: string | null | undefined,
  targetWindow: PtyRendererDelivery
): void {
  if (!ptyId) {
    return
  }
  const current = resolvePtyHolderWindow(ptyId)
  if (!isSameWindow(current, targetWindow)) {
    setPtyWindowHolder(ptyId, targetWindow)
  }
}
