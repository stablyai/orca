import { ConfirmModal } from '../../../components/sheets/ConfirmModal'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { View } from 'react-native'
import { MobileStateButton, MobileStateView } from '../../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileDocPreview } from '../../../mobile-web-shell/bridge/native-capabilities/bridge-doc-preview-verb'
import { spacing } from '../../../theme/mobile-theme'
import type { NativeDocPreviewProps } from './native-doc-preview-props'

export function MobileNativeDocPreview(props: NativeDocPreviewProps) {
  const { worktreeId, entryRelativePath, executionHost } = props.source
  return (
    <NativeDocPreviewDocument
      key={JSON.stringify([worktreeId, entryRelativePath, executionHost])}
      {...props}
    />
  )
}

function NativeDocPreviewDocument({
  bridge,
  source,
  sourceRevision,
  locationSuffix = '',
  renderPreview,
  fallback
}: NativeDocPreviewProps) {
  const t = useMobileTranslation()
  const { worktreeId, entryRelativePath, executionHost } = source
  const [confirmWorkspaceResources, setConfirmWorkspaceResources] = useState(false)
  const [workspaceApproval, setWorkspaceApproval] = useState<{ revision?: string } | null>(null)
  const allowWorkspaceResources =
    workspaceApproval !== null && workspaceApproval.revision === sourceRevision
  useLayoutEffect(() => {
    setWorkspaceApproval(null)
    setConfirmWorkspaceResources(false)
  }, [sourceRevision])
  const operation = useMemo(
    () => ({
      bridge,
      revision: sourceRevision,
      source: {
        worktreeId,
        entryRelativePath,
        executionHost,
        ...(allowWorkspaceResources ? { allowWorkspaceResources: true as const } : {})
      }
    }),
    [bridge, sourceRevision, worktreeId, entryRelativePath, executionHost, allowWorkspaceResources]
  )
  const [result, setResult] = useState<{
    operation: typeof operation
    preview: MobileDocPreview | null
  } | null>(null)
  const failPreview = useCallback(
    (grantId: string) => {
      void bridge.close(grantId).catch(() => {})
      setResult((current) =>
        current?.preview?.grantId === grantId ? { ...current, preview: null } : current
      )
    },
    [bridge]
  )
  useEffect(() => {
    const { bridge, source } = operation
    if (!bridge.connected) {
      return
    }
    let active = true
    let opened: MobileDocPreview | null = null
    void bridge
      .open(source)
      .catch(() => null)
      .then((preview) => {
        opened = preview
        if (active) {
          setResult({ operation, preview })
        } else if (preview) {
          void bridge.close(preview.grantId).catch(() => {})
        }
      })
    return () => {
      active = false
      if (opened) {
        void bridge.close(opened.grantId).catch(() => {})
      }
    }
  }, [operation])

  if (result?.operation !== operation) {
    return (
      <MobileStateView
        loading
        title={t('components.htmlPreview.loading', 'Loading HTML preview…')}
      />
    )
  }
  if (!result.preview) {
    return fallback()
  }
  const preview = (
    <View style={{ flex: 1 }}>
      <View
        style={{ flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: spacing.md }}
      >
        <MobileStateButton
          label={
            allowWorkspaceResources
              ? t('components.htmlPreview.restrictWorkspaceFiles', 'Restrict workspace files')
              : t('components.htmlPreview.allowWorkspaceFiles', 'Allow all workspace files')
          }
          onPress={() => {
            if (allowWorkspaceResources) {
              setWorkspaceApproval(null)
            } else {
              setConfirmWorkspaceResources(true)
            }
          }}
        />
      </View>
      <DocPreviewFrame
        key={result.preview.grantId}
        grantId={result.preview.grantId}
        url={result.preview.url + locationSuffix}
        onUnavailable={failPreview}
      />
      <ConfirmModal
        visible={confirmWorkspaceResources}
        title={t('components.htmlPreview.allowWorkspaceFiles', 'Allow all workspace files')}
        message={t(
          'components.htmlPreview.workspaceFileAccess',
          'This HTML can read any file in this workspace while the preview is open.'
        )}
        confirmLabel={t('components.htmlPreview.allowWorkspaceFilesConfirm', 'Allow files')}
        onConfirm={() => setWorkspaceApproval({ revision: sourceRevision })}
        onCancel={() => setConfirmWorkspaceResources(false)}
      />
    </View>
  )
  return renderPreview ? renderPreview(preview) : preview
}

const DESKTOP_WIDTH = 1024

function DocPreviewFrame({
  url,
  grantId,
  onUnavailable
}: {
  url: string
  grantId: string
  onUnavailable: (grantId: string) => void
}) {
  const t = useMobileTranslation()
  const viewport = useRef<HTMLDivElement | null>(null)
  const frame = useRef<HTMLIFrameElement | null>(null)
  const loadUrl = url.split('#', 1)[0]

  useLayoutEffect(() => {
    const timer = setTimeout(() => onUnavailable(grantId), 10_000)
    const ready = (event: MessageEvent<unknown>) => {
      if (
        event.source === frame.current?.contentWindow &&
        event.origin === 'null' &&
        event.data === 'orca-doc-preview-ready'
      ) {
        clearTimeout(timer)
      }
    }
    window.addEventListener('message', ready)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('message', ready)
    }
  }, [grantId, loadUrl, onUnavailable])

  useEffect(() => {
    const host = viewport.current
    const document = frame.current
    if (!host || !document) {
      return
    }
    let zoom = 1
    let pinchZoom = 1
    let pinchOffset = 0
    let pinchX = 0
    let paint = 0
    const scale = () => Math.min(1, host.clientWidth / DESKTOP_WIDTH) * zoom
    const resize = () => {
      const value = scale()
      if (value > 0) {
        document.style.width = `${Math.max(DESKTOP_WIDTH, host.clientWidth)}px`
        document.style.zoom = String(value)
        document.style.height = `${host.clientHeight / value}px`
      }
    }
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    resize()
    const receivePinch = (event: MessageEvent<unknown>) => {
      if (
        event.source !== document.contentWindow ||
        event.origin !== 'null' ||
        typeof event.data !== 'object' ||
        event.data === null ||
        !('type' in event.data) ||
        event.data.type !== 'orca-doc-preview-pinch'
      ) {
        return
      }
      const data = event.data
      if (
        !('phase' in data) ||
        !('x' in data) ||
        typeof data.x !== 'number' ||
        !Number.isFinite(data.x)
      ) {
        return
      }
      if (data.phase === 'start') {
        cancelAnimationFrame(paint)
        pinchZoom = zoom
        pinchOffset = host.scrollLeft
        pinchX = Math.max(0, Math.min(host.clientWidth, data.x - host.getBoundingClientRect().left))
      } else if (
        data.phase === 'move' &&
        'factor' in data &&
        typeof data.factor === 'number' &&
        Number.isFinite(data.factor) &&
        pinchZoom > 0
      ) {
        const next = Math.min(4, Math.max(1, pinchZoom * data.factor))
        const scroll = ((pinchOffset + pinchX) * next) / pinchZoom - pinchX
        cancelAnimationFrame(paint)
        paint = requestAnimationFrame(() => {
          zoom = next
          resize()
          host.scrollLeft = scroll
        })
      }
    }
    window.addEventListener('message', receivePinch)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(paint)
      window.removeEventListener('message', receivePinch)
    }
  }, [])

  return (
    <div ref={viewport} style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
      <iframe
        ref={frame}
        title={t('components.htmlPreview.title', 'HTML preview')}
        src={url}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'"
        style={{
          display: 'block',
          border: 0,
          width: DESKTOP_WIDTH,
          height: '100%',
          backgroundColor: '#ffffff'
        }}
      />
    </div>
  )
}
