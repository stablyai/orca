import type { BrowserClientPageRendererIdentity } from '../../../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'

let nextUsedOrder = 0

export function nextBrowserClientPageUsedOrder(): number {
  nextUsedOrder += 1
  return nextUsedOrder
}

export type BrowserClientRetainedRendererPage = {
  key: string
  identity: BrowserClientPageRendererIdentity
  host: HTMLDivElement
  webview: Electron.WebviewTag
  status: 'attaching' | 'attached' | 'retiring'
  webContentsId: number | null
  metadataRevision: number
  attachmentObserved: boolean
  lastUsedOrder: number
  visibleAttachment: { container: HTMLElement; stopTrackingViewport: () => void } | null
  mount: Promise<{ webContentsId: number }>
  resolveMount: (value: { webContentsId: number }) => void
  rejectMount: (error: Error) => void
  attachTimer: ReturnType<typeof setTimeout>
  onAttached: EventListener
  releasePreparation: () => void
  onDestroyed: EventListener
  onRendererGone: EventListener
  onLoadCommit: (event: Electron.LoadCommitEvent) => void
  releaseDragPassthroughSurface: () => void
  releasePaintRetention: () => void
}
