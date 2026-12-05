import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import type { PreloadWindowKind } from '../../../../../shared/window-ownership/window-identity-arguments'

export type RendererWindowKind = PreloadWindowKind | 'bot'

export function currentWindowKey(): string {
  const raw = typeof window !== 'undefined' ? window.api?.ownership?.windowKey : undefined
  return typeof raw === 'string' && raw.length > 0 ? raw : MAIN_WINDOW_KEY
}

export function currentWindowKind(): RendererWindowKind {
  const raw: string | undefined =
    typeof window !== 'undefined' ? window.api?.ownership?.windowKind : undefined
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

/** Project and bot windows hold a set of workspaces with a scoped sidebar. */
export function isSetWindow(): boolean {
  const kind = currentWindowKind()
  return kind === 'project' || kind === 'bot'
}

export function isTabWindow(): boolean {
  return currentWindowKind() === 'tab'
}

/** Workspace and tab windows draw one workspace: no sidebar, rail or status bar. */
export function isSingleWorkspaceWindow(): boolean {
  const kind = currentWindowKind()
  return kind === 'workspace' || kind === 'tab'
}
