import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import type { ProjectWindowScope } from '../../../../../shared/sidebar-list/project-window-scope'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import type { PreloadWindowKind } from '../../../../../shared/window-ownership/window-identity-arguments'

export function currentWindowKey(): string {
  const raw = typeof window !== 'undefined' ? window.api?.ownership?.windowKey : undefined
  return typeof raw === 'string' && raw.length > 0 ? raw : MAIN_WINDOW_KEY
}

export function currentWindowKind(): PreloadWindowKind {
  const raw = typeof window !== 'undefined' ? window.api?.ownership?.windowKind : undefined
  return raw === 'workspace' ||
    raw === 'project' ||
    raw === 'bot' ||
    raw === 'tab' ||
    raw === 'dashboard' ||
    raw === 'space'
    ? raw
    : 'main'
}

export function isMainWindow(): boolean {
  return currentWindowKind() === 'main'
}

export function isProjectWindow(): boolean {
  return currentWindowKind() === 'project'
}

export function isBotWindow(): boolean {
  return currentWindowKind() === 'bot'
}

export function isWorkspaceWindow(): boolean {
  return currentWindowKind() === 'workspace'
}

/** Project and bot windows hold a set of workspaces with a scoped sidebar. */
export function isSetWindow(): boolean {
  const kind = currentWindowKind()
  return kind === 'project' || kind === 'bot'
}

export function isTabWindow(): boolean {
  return currentWindowKind() === 'tab'
}

/** Workspace and tab windows scope their sidebar to one workspace (plus its child lineage) and omit the status bar. */
export function isSingleWorkspaceWindow(): boolean {
  const kind = currentWindowKind()
  return kind === 'workspace' || kind === 'tab'
}

/** Popped-out sidebar windows (bot, workspace, or mixed) share one claim-driven shell. */
export function isSecondarySidebarWindow(): boolean {
  const kind = currentWindowKind()
  return kind === 'bot' || kind === 'workspace'
}

/** True for any popped-out full window (project, bot, workspace, or tab). */
export function isSecondaryAppWindow(): boolean {
  const kind = currentWindowKind()
  return kind === 'project' || kind === 'bot' || kind === 'workspace' || kind === 'tab'
}

/** Whether "Hide popped-out" applies for the effective view: main desktop window, never scoped or paired web. */
export function canHidePoppedOut(options?: {
  readonly effectiveWindowKey?: string
  readonly projectScope?: ProjectWindowScope | null
}): boolean {
  if (isPairedWebClientWindow() || options?.projectScope) {
    return false
  }
  return options?.effectiveWindowKey !== undefined
    ? options.effectiveWindowKey === MAIN_WINDOW_KEY
    : isMainWindow()
}
