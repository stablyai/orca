// Resolves which full window holds a workspace for terminal reveal routing.
// The desktop window-ownership adapter installs its owner resolver here.
// Once installed, that resolver's answer is final.
// The chain below (PTY holder, view report, then any live full window)
// runs only while no resolver is installed.

import type { PtyRendererDelivery } from '../runtime/terminal/pty/pty-host-bindings'
import {
  isPtyRendererWindowLive,
  resolvePtyHolderWindow
} from '../ipc/pty/delivery/pty-window-holder'

/** Matches AppWindowEntry's window identity and delivery surface without requiring Electron types in tests. */
export type WorkspaceOwnerWindowEntry = {
  readonly windowKey: string
  readonly window: PtyRendererDelivery
}

// The adapter maps worktreeId to a WorkspaceIdentity and returns the window owning it, or null when closed.
export type WorkspaceOwnerWindowResolver = (
  worktreeId: string,
  ptyId?: string | null
) => WorkspaceOwnerWindowEntry | null

// Null-initialized wrapper avoids Rolldown no-op folding (STA-5661).
let workspaceOwnerWindowResolverImpl: WorkspaceOwnerWindowResolver | null = null

/** Registers the workspace -> owner window resolver; once installed its answer is final. */
export function setWorkspaceOwnerWindowResolver(
  resolver: WorkspaceOwnerWindowResolver | null
): void {
  workspaceOwnerWindowResolverImpl = resolver
}

export type ResolveRevealTargetWindowArgs = {
  worktreeId: string
  ptyId?: string | null
  mainWindow: PtyRendererDelivery | null
  /** Live PTYs already registered in `worktreeId`, used to locate its holder window when no resolver is installed. */
  listWorktreePtyIds?: (worktreeId: string) => readonly string[]
  /** Window id currently reporting `viewByWorkspace` for `worktreeId`, used when no resolver is installed. */
  reportingWindowId?: (worktreeId: string) => number | null
  /** Resolves a BrowserWindow.id to its live delivery window. */
  windowById?: (windowId: number) => PtyRendererDelivery | null
  /** Without a resolver, the live full window to fall back to if `mainWindow` is closed. */
  fallbackFullWindow?: () => PtyRendererDelivery | null
}

function isSameWindow(a: PtyRendererDelivery | null, b: PtyRendererDelivery | null): boolean {
  return Boolean(
    a &&
    b &&
    (a === b ||
      (isPtyRendererWindowLive(a) &&
        isPtyRendererWindowLive(b) &&
        (a.webContents === b.webContents || a.webContents.id === b.webContents.id)))
  )
}

/**
 * Resolves the window that should reveal a runtime-created terminal in `worktreeId`.
 * When the owner resolver is installed, its answer is final: null means
 * the owner window is closed (caller fails closed or re-creates main), never another window.
 * Without an installed resolver, falls back through PTY holders and view reports.
 */
export function resolveRevealTargetWindow(
  args: ResolveRevealTargetWindowArgs
): PtyRendererDelivery | null {
  const { worktreeId, ptyId, mainWindow } = args

  // Final once installed: never fall through to another live window when the resolver says the owner is absent.
  if (workspaceOwnerWindowResolverImpl !== null) {
    const entry = workspaceOwnerWindowResolverImpl(worktreeId, ptyId)
    return entry && isPtyRendererWindowLive(entry.window) ? entry.window : null
  }

  // Fallback chain for when no resolver is installed.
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
