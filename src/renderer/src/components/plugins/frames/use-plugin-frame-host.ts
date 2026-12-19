import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { FRAME_EVENTS } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import {
  PLUGIN_FRAME_IPC_CHANNEL,
  PLUGIN_FRAME_KEY_CHANNEL
} from '../../../../../shared/plugins/frames/plugin-frame-guest'
import { pluginEvent } from '../../../../../shared/plugins/frames/plugin-protocol'
import { pluginPanelPushSchema } from '../../../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import {
  createPluginFrameEnvelopeHandler,
  createPluginFrameMessageHandler,
  type PluginFrameDeclarativeChannel,
  type PluginFrameEditorChannel
} from './plugin-frame-host'
import {
  pluginFrameWindowOf,
  readPluginGuestMessage,
  type PluginFrameElement
} from './plugin-frame-element'
import { createPanelWatchdog } from '../../right-sidebar/plugin-panels/health/plugin-panel-watchdog'
import { usePluginFrameThemeSync } from './use-plugin-panel-theme-revision'

/** Wires one plugin frame (panel or editor, iframe or guest): message host, watchdog and live theme. */
export function usePluginFrameHost(options: {
  surface: 'panel' | 'editor'
  frameRef: RefObject<PluginFrameElement | null>
  /** Changes whenever a new document mounts; null while none is ready. */
  frameKey: string | null
  sessionToken: string | null
  editor?: PluginFrameEditorChannel
  declarative?: PluginFrameDeclarativeChannel
  /** Must be stable: a one-shot grant from presses on Orca's own controls. */
  consumeHostActivation?: () => boolean
  /** Must be stable: counts the panel's host calls in flight. */
  trackHostCall?: () => () => void
  onUnresponsive: () => void
  /** The guest's WebContents went away under an unchanged document (closed, crashed). */
  onGuestGone?: () => void
  /** False while a kept panel is hidden: no pings, and nothing it sends counts as a user press. */
  visible?: boolean
}): { onFrameLoad: () => void } {
  const {
    surface,
    frameRef,
    frameKey,
    sessionToken,
    editor,
    declarative,
    consumeHostActivation,
    trackHostCall,
    visible = true
  } = options
  // Each load owns its visibility grant and probe, even when navigation reuses the frame key.
  const [loadedDocument, setLoadedDocument] = useState<{ frameKey: string } | null>(null)
  const onUnresponsiveRef = useRef(options.onUnresponsive)
  const onGuestGoneRef = useRef(options.onGuestGone)
  // Why a ref: main rotates sessions without replacing the document or its in-flight calls.
  const sessionTokenRef = useRef(sessionToken)
  const visibleRef = useRef(visible)
  useLayoutEffect(() => {
    onUnresponsiveRef.current = options.onUnresponsive
    onGuestGoneRef.current = options.onGuestGone
    sessionTokenRef.current = sessionToken
    visibleRef.current = visible
  })
  const getFrameWindow = useMemo(() => () => pluginFrameWindowOf(frameRef.current), [frameRef])
  usePluginFrameThemeSync(getFrameWindow)

  const isDeclarative = Boolean(declarative)
  const watchdog = useMemo(
    () =>
      createPanelWatchdog({
        declarative: isDeclarative,
        sendPing: (pingId) =>
          getFrameWindow()?.postMessage(pluginEvent(FRAME_EVENTS.ping, pingId), '*'),
        onUnresponsive: () => onUnresponsiveRef.current()
      }),
    [getFrameWindow, isDeclarative]
  )

  // Why layout: the shell posts `ready` as soon as it parses, so listen before it can.
  useLayoutEffect(() => {
    const element = frameRef.current
    if (!frameKey || !element) {
      return
    }
    let active = true
    const hostOptions = {
      surface,
      getFrameWindow,
      getSessionToken: () => sessionTokenRef.current,
      isActive: () => active,
      onPong: (pingId: number) => watchdog.handlePong(pingId),
      allowsActivation: () => visibleRef.current,
      editor,
      declarative,
      consumeHostActivation,
      trackHostCall
    }
    if (element instanceof HTMLIFrameElement) {
      const handler = createPluginFrameMessageHandler(hostOptions)
      window.addEventListener('message', handler)
      return () => {
        active = false
        window.removeEventListener('message', handler)
      }
    }
    // A guest's `ipc-message` can only come from that guest, so the element is the sender check.
    const handle = createPluginFrameEnvelopeHandler(hostOptions)
    const onMessage = (event: Event): void => {
      const message = readPluginGuestMessage(event, PLUGIN_FRAME_IPC_CHANNEL)
      if (message) {
        // A hidden guest is inert, so a stamp it sends is stale or forged: it never counts.
        const gesture = visibleRef.current ? message.gesture : 0
        handle(message.data, { userActivation: gesture > 0, transport: 'guest', gesture })
        return
      }
      // Trusted modifier chords: the preload saw these as real key presses in this guest.
      const chord = readPluginGuestMessage(event, PLUGIN_FRAME_KEY_CHANNEL)
      if (chord && visibleRef.current) {
        handle(pluginEvent(FRAME_EVENTS.editorKeydown, chord.data), {
          userActivation: true,
          transport: 'guest',
          trustedChord: true
        })
      }
    }
    const onReady = (): void => setLoadedDocument({ frameKey })
    const onGone = (): void => onGuestGoneRef.current?.()
    element.addEventListener('ipc-message', onMessage)
    element.addEventListener('dom-ready', onReady)
    element.addEventListener('destroyed', onGone)
    element.addEventListener('render-process-gone', onGone)
    return () => {
      active = false
      element.removeEventListener('ipc-message', onMessage)
      element.removeEventListener('dom-ready', onReady)
      element.removeEventListener('destroyed', onGone)
      element.removeEventListener('render-process-gone', onGone)
    }
  }, [
    consumeHostActivation,
    declarative,
    editor,
    frameKey,
    frameRef,
    getFrameWindow,
    surface,
    trackHostCall,
    watchdog
  ])

  // Worker posts, subscribed events and data changes for this panel, while its document lives.
  useEffect(() => {
    const subscribe = window.api?.plugins?.subscribePanelPush
    if (!frameKey || !sessionToken || !subscribe) {
      return
    }
    return subscribe(sessionToken, (raw) => {
      const push = pluginPanelPushSchema.safeParse(raw)
      if (push.success) {
        getFrameWindow()?.postMessage(pluginEvent(FRAME_EVENTS.push, push.data), '*')
      }
    })
  }, [frameKey, getFrameWindow, sessionToken])

  useLayoutEffect(() => {
    // Why not while hidden: a hidden page's timers are throttled, so a late pong could suspend a
    // healthy panel. Showing it again starts the watchdog, which pings at once.
    if (!frameKey || loadedDocument?.frameKey !== frameKey || !visible) {
      return
    }
    const guestId = isDeclarative ? pluginGuestId(frameRef.current) : null
    const setVisible = window.api?.plugins?.setDeclarativePanelVisible
    if (guestId !== null) {
      setVisible?.(guestId, true)
    }
    watchdog.start()
    return () => {
      watchdog.stop()
      if (guestId !== null) {
        setVisible?.(guestId, false)
      }
    }
  }, [frameKey, frameRef, isDeclarative, loadedDocument, visible, watchdog])

  return { onFrameLoad: () => setLoadedDocument(frameKey ? { frameKey } : null) }
}

function pluginGuestId(element: PluginFrameElement | null): number | null {
  try {
    return element?.getWebContentsId?.() ?? null
  } catch {
    // The guest detached between dom-ready and commit.
    return null
  }
}
