import { useEffect, useRef, useState } from 'react'
import { AlertCircle, Loader2 } from 'lucide-react'
import { ORCA_BROWSER_GUEST_WEB_PREFERENCES_ATTRIBUTE } from '../../../../shared/browser/guest-lifecycle/browser-guest-web-preferences'
import { moveFocusToRendererBeforeWebviewDetach } from '@/components/browser-pane/host-guest/webview-registry'
import { getUIZoomFactor } from '@/app-shell/chrome/ui-zoom'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

type PreviewState = 'loading' | 'ready' | 'unavailable'
const ARTIFACT_PREVIEW_LOAD_TIMEOUT_MS = 20_000

function scheduleArtifactPreviewTimeout(onTimeout: () => void): () => void {
  const timeout = setTimeout(onTimeout, ARTIFACT_PREVIEW_LOAD_TIMEOUT_MS)
  return () => clearTimeout(timeout)
}

function artifactPreviewUrl(shareUrl: string): string {
  const url = new URL(shareUrl)
  url.searchParams.set('embed', '1')
  return url.toString()
}

function attachArtifactWebview({
  container,
  partition,
  shareUrl,
  onLoadStarted,
  onLoadStopped,
  onLoadFailed,
  onDomReady
}: {
  container: HTMLDivElement
  partition: string
  shareUrl: string
  onLoadStarted: () => void
  onLoadStopped: () => void
  onLoadFailed: (event: Electron.DidFailLoadEvent) => void
  onDomReady: (webview: Electron.WebviewTag) => void
}): () => void {
  const webview = document.createElement('webview') as Electron.WebviewTag
  webview.setAttribute('partition', partition)
  // Isolated so an artifact's zoom never leaks to other pages on the same origin.
  webview.setAttribute(
    'webpreferences',
    `${ORCA_BROWSER_GUEST_WEB_PREFERENCES_ATTRIBUTE},zoomMode=isolated`
  )
  webview.setAttribute(
    'aria-label',
    translate('auto.components.artifacts.preview', 'Artifact preview')
  )
  webview.style.display = 'flex'
  webview.style.width = '100%'
  webview.style.height = '100%'
  webview.style.border = 'none'
  // Why: forcing white flashes beneath dark artifact pages during navigation.
  webview.addEventListener('did-start-loading', onLoadStarted)
  webview.addEventListener('did-stop-loading', onLoadStopped)
  webview.addEventListener('did-fail-load', onLoadFailed)
  const handleDomReady = (): void => onDomReady(webview)
  webview.addEventListener('dom-ready', handleDomReady)
  container.appendChild(webview)
  webview.setAttribute('src', artifactPreviewUrl(shareUrl))

  return () => {
    webview.removeEventListener('did-start-loading', onLoadStarted)
    webview.removeEventListener('did-stop-loading', onLoadStopped)
    webview.removeEventListener('did-fail-load', onLoadFailed)
    webview.removeEventListener('dom-ready', handleDomReady)
    moveFocusToRendererBeforeWebviewDetach(webview)
    webview.remove()
  }
}

/** Scale relative to Orca's UI zoom, so 100% matches the app instead of the raw page size. */
function applyArtifactZoom(webview: Electron.WebviewTag | null, zoom: number): void {
  try {
    webview?.setZoomFactor(getUIZoomFactor() * zoom)
  } catch {
    // Throws once the guest detaches.
  }
}

export function ArtifactPreview({
  shareUrl,
  zoom = 1
}: {
  shareUrl: string
  zoom?: number
}): React.JSX.Element {
  const t = useTranslate()
  const containerRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<PreviewState>('loading')
  // Set only after dom-ready: Electron throws on setZoomFactor before the guest attaches.
  const readyWebviewRef = useRef<Electron.WebviewTag | null>(null)
  const zoomRef = useRef(zoom)

  useEffect(() => {
    zoomRef.current = zoom
    applyArtifactZoom(readyWebviewRef.current, zoom)
  }, [zoom])

  // Electron copies the window zoom onto the guest when Orca's UI zoom changes; restore ours on top of it.
  useEffect(() => {
    let frame = 0
    const onResize = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() =>
        applyArtifactZoom(readyWebviewRef.current, zoomRef.current)
      )
    }
    window.addEventListener('resize', onResize)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let detachPreview: (() => void) | undefined
    let cancelLoadTimeout: (() => void) | undefined
    let loadFailed = false
    const clearLoadTimeout = (): void => {
      cancelLoadTimeout?.()
      cancelLoadTimeout = undefined
    }
    const startLoadTimeout = (): void => {
      clearLoadTimeout()
      cancelLoadTimeout = scheduleArtifactPreviewTimeout(() => {
        loadFailed = true
        setState('unavailable')
      })
    }
    const onLoadStarted = (): void => {
      loadFailed = false
      setState('loading')
      startLoadTimeout()
    }
    const onLoadStopped = (): void => {
      clearLoadTimeout()
      if (!loadFailed) {
        setState('ready')
      }
    }
    const onDomReady = (webview: Electron.WebviewTag): void => {
      readyWebviewRef.current = webview
      applyArtifactZoom(webview, zoomRef.current)
    }
    const onLoadFailed = (event: Electron.DidFailLoadEvent): void => {
      if (!event.isMainFrame || event.errorCode === -3) {
        return
      }
      clearLoadTimeout()
      loadFailed = true
      setState('unavailable')
    }

    setState('loading')
    startLoadTimeout()
    void window.api.browser
      .sessionResolvePartition({ profileId: null })
      .then((partition) => {
        if (disposed || !partition || !containerRef.current) {
          if (!disposed) {
            clearLoadTimeout()
            setState('unavailable')
          }
          return
        }

        detachPreview = attachArtifactWebview({
          container: containerRef.current,
          partition,
          shareUrl,
          onLoadStarted,
          onLoadStopped,
          onLoadFailed,
          onDomReady
        })
        startLoadTimeout()
      })
      .catch(() => {
        if (!disposed) {
          clearLoadTimeout()
          setState('unavailable')
        }
      })

    return () => {
      disposed = true
      clearLoadTimeout()
      readyWebviewRef.current = null
      detachPreview?.()
    }
  }, [shareUrl])

  return (
    <div className="flex min-h-0 flex-1 bg-muted/20 p-3">
      <div
        className="relative flex min-h-0 flex-1 overflow-hidden rounded-xl border border-border/70 bg-editor-surface shadow-xs"
        ref={containerRef}
      >
        {state === 'loading' ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-editor-surface">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : null}
        {state === 'unavailable' ? (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-editor-surface px-6 text-center">
            <AlertCircle className="size-6 text-muted-foreground" />
            <p className="text-sm font-medium">
              {t('auto.components.artifacts.previewUnavailable', 'Preview unavailable')}
            </p>
            <p className="max-w-sm text-xs text-muted-foreground">
              {t(
                'auto.components.artifacts.previewUnavailableDescription',
                'Open this artifact in your browser to view it.'
              )}
            </p>
          </div>
        ) : null}
      </div>
    </div>
  )
}
