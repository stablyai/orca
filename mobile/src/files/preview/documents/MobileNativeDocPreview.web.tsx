import { ConfirmModal } from '../../../components/sheets/ConfirmModal'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { View } from 'react-native'
import { MobileStateButton, MobileStateView } from '../../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type {
  MobileDocPreview,
  MobileDocPreviewBridge
} from '../../../mobile-web-shell/bridge/native-capabilities/bridge-doc-preview-verb'
import { docPreviewSha256Hex } from '../../../mobile-web-shell/native-capabilities/doc-preview-digest'
import { cancelledShellNavigationTarget } from '../../../mobile-web-shell/routing/cancelled-navigation-target'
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
  fallback
}: NativeDocPreviewProps) {
  const t = useMobileTranslation()
  const { worktreeId, entryRelativePath, executionHost } = source
  const sourceSha256 = useMemo(
    () =>
      sourceRevision === undefined
        ? null
        : docPreviewSha256Hex(new TextEncoder().encode(sourceRevision)),
    [sourceRevision]
  )
  type ApprovalOwner = { bridge: MobileDocPreviewBridge; revision?: string }
  const [workspaceConfirmation, setWorkspaceConfirmation] = useState<ApprovalOwner | null>(null)
  const [workspaceApproval, setWorkspaceApproval] = useState<
    (ApprovalOwner & { digest: string }) | null
  >(null)
  const [pendingExternalLink, setPendingExternalLink] = useState<string | null>(null)
  const allowWorkspaceResources =
    workspaceApproval !== null &&
    workspaceApproval.bridge === bridge &&
    workspaceApproval.revision === sourceRevision &&
    workspaceApproval.digest === sourceSha256 &&
    sourceSha256 !== null
  const operation = useMemo(
    () => ({
      bridge,
      revision: sourceRevision,
      source: {
        worktreeId,
        entryRelativePath,
        executionHost,
        ...(allowWorkspaceResources && sourceSha256 !== null
          ? {
              allowWorkspaceResources: true as const,
              approvedEntrySha256: sourceSha256
            }
          : {})
      }
    }),
    [
      bridge,
      sourceRevision,
      worktreeId,
      entryRelativePath,
      executionHost,
      allowWorkspaceResources,
      sourceSha256
    ]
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
  const requestExternalLink = useCallback((url: string) => {
    const target = cancelledShellNavigationTarget(url)
    if (target !== null) {
      setPendingExternalLink(target)
    }
  }, [])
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

  if (!bridge.connected) {
    return fallback()
  }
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
  return (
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
            } else if (sourceSha256 !== null) {
              setWorkspaceConfirmation({ bridge, revision: sourceRevision })
            }
          }}
        />
      </View>
      <DocPreviewFrame
        key={result.preview.grantId}
        grantId={result.preview.grantId}
        url={result.preview.url}
        onUnavailable={failPreview}
        onExternalLink={requestExternalLink}
      />
      <ConfirmModal
        visible={
          workspaceConfirmation !== null &&
          workspaceConfirmation.bridge === bridge &&
          workspaceConfirmation.revision === sourceRevision
        }
        title={t('components.htmlPreview.allowWorkspaceFiles', 'Allow all workspace files')}
        message={t(
          'components.htmlPreview.workspaceFileAccess',
          'This HTML can read any file in this workspace while the preview is open.'
        )}
        confirmLabel={t('components.htmlPreview.allowWorkspaceFilesConfirm', 'Allow files')}
        onConfirm={() => {
          if (sourceSha256 !== null) {
            setWorkspaceApproval({ bridge, revision: sourceRevision, digest: sourceSha256 })
          }
        }}
        onCancel={() => setWorkspaceConfirmation(null)}
      />
      <ConfirmModal
        visible={pendingExternalLink !== null}
        title={t('components.htmlPreview.openLink', 'Open external link?')}
        message={pendingExternalLink ?? ''}
        confirmLabel={t('components.htmlPreview.openLinkConfirm', 'Open link')}
        onConfirm={() => {
          if (pendingExternalLink !== null) {
            bridge.openExternalLink(pendingExternalLink)
          }
        }}
        onCancel={() => setPendingExternalLink(null)}
      />
    </View>
  )
}

const DESKTOP_WIDTH = 1024

function DocPreviewFrame({
  url,
  grantId,
  onUnavailable,
  onExternalLink
}: {
  url: string
  grantId: string
  onUnavailable: (grantId: string) => void
  onExternalLink: (url: string) => void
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
    const receiveMessage = (event: MessageEvent<unknown>) => {
      if (
        event.source !== document.contentWindow ||
        event.origin !== 'null' ||
        typeof event.data !== 'object' ||
        event.data === null ||
        !('type' in event.data)
      ) {
        return
      }
      const data = event.data
      if (data.type === 'orca-doc-preview-link') {
        if ('url' in data && typeof data.url === 'string') {
          onExternalLink(data.url)
        }
        return
      }
      if (data.type !== 'orca-doc-preview-pinch') {
        return
      }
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
    window.addEventListener('message', receiveMessage)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(paint)
      window.removeEventListener('message', receiveMessage)
    }
  }, [onExternalLink])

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
