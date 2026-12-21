import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isPluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'
import { PLUGIN_PANEL_FRAME_NAME_PREFIX } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { fillPluginPanelShell } from '../../plugins/frames/plugin-panel-design-token-css'
import {
  PluginFrameView,
  usablePluginFrameGuest,
  type PluginFrameElement
} from '../../plugins/frames/plugin-frame-element'
import { PluginDeclarativePanel } from './declarative/PluginDeclarativePanel'
import { PluginPanelToast } from './PluginPanelToast'
import { newPluginFrameInstanceId } from './plugin-frame-instance-id'
import { usePluginFrameHost } from '../../plugins/frames/use-plugin-frame-host'
import { usePluginFrameEntry } from '../../plugins/frames/use-plugin-frame-entry'
import {
  reportPluginPanelFailure,
  useReportFramePanelDraw
} from './health/use-plugin-panel-draw-report'
import {
  usePluginPanels,
  usePluginPanelsStore
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

type PluginPanelProps = {
  tabKey: string
  /** False while a kept panel is hidden behind another tab or a closed sidebar. */
  visible?: boolean
  /** Asks the host to close this hidden panel; it loads again when next shown. */
  onEvict?: () => void
}

function PluginPanelMessage({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}

function PluginPanel({
  tabKey,
  visible = true,
  onEvict
}: PluginPanelProps): React.JSX.Element | null {
  const t = useTranslate()
  const panels = usePluginPanels()
  const setPanelHealth = usePluginPanelsStore((state) => state.setPanelHealth)
  const panel = isPluginPanelTabKey(tabKey)
    ? (panels.find((entry) => entry.tabKey === tabKey) ?? null)
    : null
  const frameRef = useRef<PluginFrameElement | null>(null)
  const { entry, markUnresponsive, remountGone } = usePluginFrameEntry(
    'panel',
    panel?.pluginKey ?? null,
    panel?.id ?? null
  )
  const guest = usablePluginFrameGuest(entry.status === 'ready' ? entry.guest : undefined)
  const declarative = entry.status === 'ready' && entry.ui === 'components'
  const panelShell = entry.status === 'ready' && !guest && !declarative ? entry.html : null
  // Why memoized: a new srcdoc reloads the frame; theme changes arrive as messages instead.
  const panelDocument = useMemo(
    () => (panelShell ? fillPluginPanelShell(panelShell) : null),
    [panelShell]
  )
  const panelFrameKey = entry.status === 'ready' ? `${tabKey}:${entry.revision}` : null
  // A hidden panel is kept only while it is ready with the document it showed; anything else
  // (an error, a suspension, a new revision) closes it, so showing it again loads it fresh.
  // The frame key last rendered while shown; adjusted during render, so no ref is read here.
  const [shownFrameKey, setShownFrameKey] = useState(panelFrameKey)
  if (visible && shownFrameKey !== panelFrameKey) {
    setShownFrameKey(panelFrameKey)
  }
  const staleWhileHidden =
    !visible && (declarative || panelFrameKey === null || panelFrameKey !== shownFrameKey)
  const [instanceId, setInstanceId] = useState(newPluginFrameInstanceId)
  const lastFrameKeyRef = useRef(panelFrameKey)
  useLayoutEffect(() => {
    if (lastFrameKeyRef.current === panelFrameKey) {
      return
    }
    lastFrameKeyRef.current = panelFrameKey
    setInstanceId(newPluginFrameInstanceId())
  }, [panelFrameKey])
  useEffect(() => {
    const frame = frameRef.current
    if (!frame || !guest) {
      return
    }
    const onStartLoading = (): void => setInstanceId(newPluginFrameInstanceId())
    frame.addEventListener('did-start-loading', onStartLoading)
    return () => frame.removeEventListener('did-start-loading', onStartLoading)
  }, [guest, panelFrameKey])
  // Why evict rather than remount: a hidden guest must stay the document the person last saw.
  const onGuestGone = visible
    ? () => {
        setInstanceId(newPluginFrameInstanceId())
        remountGone()
      }
    : onEvict
  const { onFrameLoad, frameReady } = usePluginFrameHost({
    surface: 'panel',
    frameRef,
    // Why null: a declarative panel's own host wires its hidden guest instead, and a stale
    // hidden panel is about to be closed.
    frameKey: declarative || staleWhileHidden ? null : panelFrameKey,
    sessionToken: entry.status === 'ready' ? entry.sessionToken : null,
    frameInstanceId: instanceId,
    onUnresponsive: markUnresponsive,
    onGuestGone,
    visible
  })

  useEffect(() => {
    if (staleWhileHidden) {
      onEvict?.()
    }
  }, [onEvict, staleWhileHidden])

  useEffect(() => {
    // A stale hidden panel is closed without a report; it loads (and reports) when next shown.
    if (staleWhileHidden) {
      return
    }
    if (entry.status === 'ready') {
      setPanelHealth(tabKey, 'healthy')
    } else if (entry.status !== 'loading') {
      setPanelHealth(tabKey, 'error')
      reportPluginPanelFailure(
        tabKey,
        `the panel ${entry.status === 'error' ? 'could not be loaded' : 'stopped responding'}`
      )
    }
  }, [entry.status, setPanelHealth, staleWhileHidden, tabKey])
  useReportFramePanelDraw(
    tabKey,
    frameRef,
    guest && !declarative && !staleWhileHidden ? guest.url : null
  )

  // Never draw a replacement document (and start its guest) behind a hidden slot being closed.
  if (staleWhileHidden) {
    return null
  }

  // Persisted tabs can outlive an uninstalled or disabled plugin.
  if (!panel) {
    return (
      <PluginPanelMessage>
        {t(
          'auto.components.right.sidebar.PluginPanel.unavailable',
          'This plugin panel is no longer available.'
        )}
      </PluginPanelMessage>
    )
  }

  if (entry.status === 'loading') {
    return (
      <PluginPanelMessage>
        {t('auto.components.right.sidebar.PluginPanel.loading', 'Loading plugin panel...')}
      </PluginPanelMessage>
    )
  }

  if (entry.status === 'unresponsive') {
    return (
      <PluginPanelMessage>
        {t(
          'auto.components.right.sidebar.PluginPanel.unresponsive',
          'This plugin panel stopped responding and was suspended.'
        )}
      </PluginPanelMessage>
    )
  }

  if (entry.status === 'error') {
    return (
      <PluginPanelMessage>
        {t(
          'auto.components.right.sidebar.PluginPanel.loadFailed',
          'The plugin panel could not be loaded.'
        )}
      </PluginPanelMessage>
    )
  }

  if (declarative) {
    return guest && panelFrameKey ? (
      <PluginDeclarativePanel
        // A dev save keeps the panel (last good tree, memory atoms) and swaps only its guest.
        key={guest.dev ? `${tabKey}:dev` : panelFrameKey}
        tabKey={tabKey}
        hotReload={guest.dev === true}
        panelId={panel.id}
        title={panel.title}
        guest={guest}
        frameKey={panelFrameKey}
        sessionToken={entry.sessionToken}
        onUnresponsive={markUnresponsive}
        onGuestGone={remountGone}
      />
    ) : (
      <PluginPanelMessage>
        {isWebClientLocation()
          ? t(
              'auto.components.right.sidebar.PluginPanel.needsDesktop',
              'This panel runs only in the Orca desktop app.'
            )
          : t(
              'auto.components.right.sidebar.PluginPanel.needsIsolatedFrames',
              'This panel is not available: it needs isolated plugin frames, which are turned off.'
            )}
      </PluginPanelMessage>
    )
  }

  return (
    <>
      {/* The srcdoc fallback cannot see navigation start, so it never accepts a toast. */}
      {guest && entry.sessionToken && frameReady ? (
        <PluginPanelToast tabKey={tabKey} instanceId={instanceId} />
      ) : null}
      <PluginFrameView
        key={panelFrameKey}
        frameRef={frameRef}
        guest={guest}
        name={`${PLUGIN_PANEL_FRAME_NAME_PREFIX}${tabKey}`}
        srcDoc={panelDocument ?? ''}
        onLoad={() => {
          setInstanceId(newPluginFrameInstanceId())
          onFrameLoad()
        }}
        title={panel.title}
      />
    </>
  )
}

export default PluginPanel
