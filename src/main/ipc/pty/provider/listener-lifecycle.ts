import type { PtyRendererDelivery } from '../session'

export let didFinishLoadHandler: (() => void) | null = null
export let didFinishLoadWebContents: PtyRendererDelivery['webContents'] | null = null
// Module cleanup reaches closure-owned pacing state; null-initialized wrappers avoid Rolldown no-op folding (STA-5661).
let clearBackgroundedDeliverySyncForPtyImpl: ((id: string) => void) | null = null

export function clearBackgroundedDeliverySyncForPty(id: string): void {
  clearBackgroundedDeliverySyncForPtyImpl?.(id)
}

export type RendererNavigationDetails = {
  isMainFrame: boolean
  isSameDocument: boolean
}

export function setClearBackgroundedDeliverySyncForPty(fn: (id: string) => void): void {
  clearBackgroundedDeliverySyncForPtyImpl = fn
}

export function setDidFinishLoadHandler(
  handler: (() => void) | null,
  contents: PtyRendererDelivery['webContents'] | null
): void {
  didFinishLoadHandler = handler
  didFinishLoadWebContents = contents
}
