import type { PtyRendererDelivery } from '../session'

export type HeldInputRefusalReason =
  | 'input_paused'
  | 'too_large'
  | 'provider_unavailable'
  | 'write_refused'
  | 'write_error'

export type HeldInputRefusedNotice = {
  id: string
  chars: number
  reason: HeldInputRefusalReason
}

export type MovePtyToWindowOptions = {
  heldInput?: string
  onHeldInputRefused?: (notice: HeldInputRefusedNotice) => void
  /** Allow detaching to unheld main when main is closed (macOS pop-out return to closed main). */
  allowUnheldFallback?: boolean
}

export type ActivePtyWindowHolderBridges = {
  resolveHolderWindow: (ptyId: string) => PtyRendererDelivery | null
  movePtyToWindow: (
    ptyId: string,
    targetWindow: PtyRendererDelivery | null,
    options?: MovePtyToWindowOptions
  ) => boolean
  clearHolder: (ptyId: string) => void
  setDefaultWindow: (window: PtyRendererDelivery | null | undefined) => void
  dispose: () => void
}

// Null-initialized wrappers avoid Rolldown no-op folding (STA-5661).
let resolvePtyHolderWindowImpl: ((ptyId: string) => PtyRendererDelivery | null) | null = null
let movePtyToWindowImpl:
  | ((
      ptyId: string,
      targetWindow: PtyRendererDelivery | null,
      options?: MovePtyToWindowOptions
    ) => boolean)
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
export function movePtyToWindow(
  ptyId: string,
  targetWindow: PtyRendererDelivery | null,
  options?: MovePtyToWindowOptions
): boolean {
  return movePtyToWindowImpl?.(ptyId, targetWindow, options) ?? false
}

export function clearPtyWindowHolder(ptyId: string): void {
  clearPtyWindowHolderImpl?.(ptyId)
}

export function setDefaultPtyHolderWindow(window: PtyRendererDelivery | null | undefined): void {
  setDefaultPtyHolderWindowImpl?.(window)
}
