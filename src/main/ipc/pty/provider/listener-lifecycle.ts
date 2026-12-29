import type { PtyWebContents } from '../../../runtime/terminal/pty/pty-host-bindings'

export let didFinishLoadHandler: (() => void) | null = null
export let didFinishLoadWebContents: PtyWebContents | null = null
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
  contents: PtyWebContents | null
): void {
  didFinishLoadHandler = handler
  didFinishLoadWebContents = contents
}
