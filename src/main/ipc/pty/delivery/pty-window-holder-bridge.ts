import type { PtyRendererDelivery } from '../session'

export type ActivePtyWindowHolderBridges = {
  resolveHolderWindow: (ptyId: string) => PtyRendererDelivery | null
  movePtyToWindow: (ptyId: string, targetWindow: PtyRendererDelivery | null) => boolean
  clearHolder: (ptyId: string) => void
  setDefaultWindow: (window: PtyRendererDelivery | null | undefined) => void
  dispose: () => void
}

// Null-initialized wrappers avoid Rolldown no-op folding (STA-5661).
let resolvePtyHolderWindowImpl: ((ptyId: string) => PtyRendererDelivery | null) | null = null
let movePtyToWindowImpl:
  | ((ptyId: string, targetWindow: PtyRendererDelivery | null) => boolean)
  | null = null
let clearPtyWindowHolderImpl: ((ptyId: string) => void) | null = null
let setDefaultPtyHolderWindowImpl:
  | ((window: PtyRendererDelivery | null | undefined) => void)
  | null = null
let disposeActivePtyWindowHoldersImpl: (() => void) | null = null

export function setActivePtyWindowHolderBridges(
  bridges: ActivePtyWindowHolderBridges | null
): void {
  resolvePtyHolderWindowImpl = bridges?.resolveHolderWindow ?? null
  movePtyToWindowImpl = bridges?.movePtyToWindow ?? null
  clearPtyWindowHolderImpl = bridges?.clearHolder ?? null
  setDefaultPtyHolderWindowImpl = bridges?.setDefaultWindow ?? null
  disposeActivePtyWindowHoldersImpl = bridges?.dispose ?? null
}

export function disposeActivePtyWindowHolders(): void {
  disposeActivePtyWindowHoldersImpl?.()
  setActivePtyWindowHolderBridges(null)
}

export function resolvePtyHolderWindow(ptyId: string): PtyRendererDelivery | null {
  return resolvePtyHolderWindowImpl?.(ptyId) ?? null
}

/** Moves a PTY to its new holding window (attach-before-detach). Pass null to return to main. */
export function movePtyToWindow(ptyId: string, targetWindow: PtyRendererDelivery | null): boolean {
  return movePtyToWindowImpl?.(ptyId, targetWindow) ?? false
}

/** Sets a PTY's holding window; alias for attach-before-detach move for ownership callers. */
export function setPtyWindowHolder(
  ptyId: string,
  targetWindow: PtyRendererDelivery | null
): boolean {
  return movePtyToWindow(ptyId, targetWindow)
}

export function clearPtyWindowHolder(ptyId: string): void {
  clearPtyWindowHolderImpl?.(ptyId)
}

export function setDefaultPtyHolderWindow(window: PtyRendererDelivery | null | undefined): void {
  setDefaultPtyHolderWindowImpl?.(window)
}
