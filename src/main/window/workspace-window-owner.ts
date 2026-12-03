// Resolves which full window holds a workspace for terminal reveal routing.
// O1 supplies its authoritative ownerOf(workspace) resolver here; until O1 lands,
// resolution falls back through P3's PTY holder bridge and workspace view reports.

import type { PtyRendererDelivery } from '../ipc/pty/session'
import {
  isPtyRendererWindowLive,
  resolvePtyHolderWindow,
  setPtyWindowHolder
} from '../ipc/pty/delivery/pty-window-holder'

export type WorkspaceOwnerWindowResolver = (worktreeId: string) => PtyRendererDelivery | null

// Null-initialized wrapper avoids Rolldown no-op folding (STA-5661).
let workspaceOwnerWindowResolverImpl: WorkspaceOwnerWindowResolver | null = null

/** O1 registers its workspace -> window ownership resolver here so reveals route directly to the owner. */
export function setWorkspaceOwnerWindowResolver(
  resolver: WorkspaceOwnerWindowResolver | null
): void {
  workspaceOwnerWindowResolverImpl = resolver
}

export function resolveWorkspaceOwnerWindow(worktreeId: string): PtyRendererDelivery | null {
  const window = workspaceOwnerWindowResolverImpl?.(worktreeId) ?? null
  return isPtyRendererWindowLive(window) ? window : null
}

export type ResolveRevealTargetWindowArgs = {
  worktreeId: string
  ptyId?: string | null
  mainWindow: PtyRendererDelivery | null
  /** Live PTYs already registered in `worktreeId`, used to locate its holder via P3 before O1 lands. */
  listWorktreePtyIds?: (worktreeId: string) => readonly string[]
  /** Window id currently reporting `viewByWorkspace` for `worktreeId`, used when no PTY exists yet. */
  reportingWindowId?: (worktreeId: string) => number | null
  /** Resolves a BrowserWindow.id to its live delivery window. */
  windowById?: (windowId: number) => PtyRendererDelivery | null
  /** Fallback live full window if `mainWindow` is closed. */
  fallbackFullWindow?: () => PtyRendererDelivery | null
}

function isSameWindow(a: PtyRendererDelivery | null, b: PtyRendererDelivery | null): boolean {
  return Boolean(a && b && (a === b || a.webContents === b.webContents))
}

/**
 * Resolves the window that should reveal a runtime-created terminal in `worktreeId`:
 * 1. O1's workspace owner resolver (when installed).
 * 2. P3's PTY holder bridge for `ptyId` when it names a live non-main window.
 * 3. P3's PTY holder bridge for existing live PTYs in `worktreeId` (non-main holder).
 * 4. The live window currently reporting `viewByWorkspace` for `worktreeId`.
 * 5. P3's default holder (`resolvePtyHolderWindow(ptyId)`), else `mainWindow`, else any live full window.
 */
export function resolveRevealTargetWindow(
  args: ResolveRevealTargetWindowArgs
): PtyRendererDelivery | null {
  const { worktreeId, ptyId, mainWindow } = args
  const liveMain = isPtyRendererWindowLive(mainWindow) ? mainWindow : null

  const owner = resolveWorkspaceOwnerWindow(worktreeId)
  if (owner) {
    return owner
  }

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

/** Ensures P3 routes a newly created PTY to the window that will reveal it. */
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
