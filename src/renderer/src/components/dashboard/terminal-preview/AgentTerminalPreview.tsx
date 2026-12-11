import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { composeActiveTerminalTheme } from '@/components/terminal-pane/appearance/terminal-appearance'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import { TerminalKittyKeyboardModeTracker } from '../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import { replayPreviewConnectionSnapshot } from './transport/preview-terminal-snapshot-replay'
import { useEffectiveMacOptionAsAlt } from '@/lib/keyboard-layout/use-effective-mac-option-as-alt'
import {
  buildPreviewLiveAppearanceOptions,
  buildPreviewTerminalOptions,
  previewAdvertisesKittyKeyboard
} from '../../standalone-terminal/rendering/preview-terminal-options'
import { syncPreviewTerminalLigatures } from '../../standalone-terminal/rendering/preview-terminal-ligatures'
import { terminalPreviewUnavailableMessage } from './terminal-preview-unavailable-message'
import {
  resolveEffectiveTerminalAppearance,
  terminalSettingsUnderForcedColors
} from '@/lib/terminal/appearance/terminal-theme'
import { useForcedColorsPalette } from '@/hooks/theme/use-forced-colors-palette'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { usePluginFontLoadKey } from '@/store/plugins/appearance/plugin-fonts'
import { createPreviewGridClaim } from './geometry/preview-grid-claim'
import { createPreviewBoxFit } from './geometry/preview-terminal-box-fit'
import { openStandaloneTerminal } from '../../standalone-terminal/open-standalone-terminal'
import type { StandaloneTerminal } from '../../standalone-terminal/open-standalone-terminal'
import { terminalPreviewApiFor } from './transport/terminal-preview-api'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import { closeLinkActionRequest } from '@/components/link-actions/link-action-request'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import { installDashboardPreviewLinkInteraction } from './links/dashboard-preview-link-interaction'
import { useTranslate } from '@/i18n/use-translate'
import type { PreviewTerminalLinkHandler } from '../../standalone-terminal/rendering/preview-terminal-links'
import type { ITheme, Terminal } from '@xterm/xterm'
import type { DashboardCardTerminalInput } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { TerminalPreviewDataPayload } from '../../../../../shared/terminal/replay/terminal-preview'
import type { DashboardPreviewLinkSource } from './links/dashboard-preview-http-actions'

const PREVIEW_SCROLLBACK_ROWS = 24
// Preview snapshots bound history; pane scrollback would only cost memory.
const PREVIEW_SCROLLBACK_BUFFER_ROWS = 1000
const FALLBACK_COLS = 80
const FALLBACK_ROWS = 24
const RESYNC_RETRY_DELAY_MS = 150

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Claim the dialog’s grid, retaining real PTY dimensions when another owner requires scaling; stream input/output through a DOM renderer without WebGL. */
export function AgentTerminalPreview({
  ptyId,
  terminalInput = null,
  className,
  onRequestClose,
  linkSource,
  onBrowserForeground,
  autoFocus = true,
  focusRequest = 0
}: {
  ptyId: string
  /** Host-input facts relayed with the card; null routes bytes by client OS. */
  terminalInput?: DashboardCardTerminalInput | null
  className?: string
  onRequestClose?: () => void
  linkSource?: DashboardPreviewLinkSource
  onBrowserForeground?: () => void
  /** Takes the keyboard on connect; an inline view waits for a click or `focusRequest` instead. */
  autoFocus?: boolean
  /** Each new value hands the keyboard to the terminal. */
  focusRequest?: number
}): React.JSX.Element {
  const t = useTranslate()
  const containerRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const [linkRequest, setLinkRequest] = useState<LinkActionRequest | null>(null)
  const linkSourceRef = useRef(linkSource)
  const browserForegroundRef = useRef(onBrowserForeground)
  const settings = useAppStore((state) => state.settings)
  const terminalFontLoadKey = usePluginFontLoadKey(settings?.terminalFontFamily)
  const systemPrefersDark = useSystemPrefersDark()
  const macOptionAsAlt = useEffectiveMacOptionAsAlt(settings?.terminalMacOptionAsAlt)
  // Read live settings without terminal remount, PTY reconnect or snapshot repaint.
  const settingsRef = useRef(settings)
  const macOptionAsAltRef = useRef(macOptionAsAlt)
  const terminalInputRef = useRef(terminalInput)
  const onRequestCloseRef = useRef(onRequestClose)
  const autoFocusRef = useRef(autoFocus)
  // A focus request made before the terminal connected, honored once on connect.
  const pendingFocusRef = useRef(false)
  const forcedColors = useForcedColorsPalette()
  const {
    terminalTheme: composedTheme,
    terminalMode,
    terminalForcedColors
  } = useMemo(() => {
    if (!settings) {
      return { terminalTheme: null, terminalMode: 'dark' as const, terminalForcedColors: false }
    }
    const appearance = resolveEffectiveTerminalAppearance(settings, systemPrefersDark, forcedColors)
    const theme = composeActiveTerminalTheme(
      appearance.theme,
      terminalSettingsUnderForcedColors(settings, appearance)
    )
    return {
      terminalTheme: theme,
      terminalMode: appearance.mode,
      terminalForcedColors: appearance.forcedColors
    }
  }, [settings, systemPrefersDark, forcedColors])
  // Settings arrive as cloned snapshots; compare theme values before reapplying.
  const retainTheme = useShallow((theme: ITheme | null) => theme)
  const terminalTheme = retainTheme(composedTheme)
  // The terminal opens with the latest appearance; later changes, an OS contrast switch too, apply in place.
  const appearanceRef = useRef({ theme: terminalTheme, mode: terminalMode, terminalForcedColors })
  // A null snapshot means the serializer cannot find the PTY; show unavailable instead of a blank terminal.
  const [ptyGone, setPtyGone] = useState(false)

  // Refresh committed refs in layout before xterm’s next native keydown; passive effects can miss a newly relayed input profile.
  useLayoutEffect(() => {
    linkSourceRef.current = linkSource
    browserForegroundRef.current = onBrowserForeground
    settingsRef.current = settings
    macOptionAsAltRef.current = macOptionAsAlt
    terminalInputRef.current = terminalInput
    onRequestCloseRef.current = onRequestClose
    appearanceRef.current = { theme: terminalTheme, mode: terminalMode, terminalForcedColors }
  }, [
    settings,
    macOptionAsAlt,
    terminalInput,
    onRequestClose,
    linkSource,
    onBrowserForeground,
    terminalTheme,
    terminalMode,
    terminalForcedColors
  ])

  // Font changes retain the replay-driven fit, grid claim and input-owner reset.
  useEffect(() => {
    setPtyGone(false)
    const container = containerRef.current
    if (!container) {
      return
    }
    let disposed = false
    let standalone: StandaloneTerminal | null = null
    let terminal: Terminal | null = null
    let offData: (() => void) | null = null
    const previewApi = terminalPreviewApiFor(ptyId)
    let linkDefaults: PreviewTerminalLinkHandler | undefined
    let linkInteraction: ReturnType<typeof installDashboardPreviewLinkInteraction> | null = null
    const sendInput = (data: string): boolean | Promise<boolean> => previewApi.input(ptyId, data)
    const installLinks = (): void => {
      if (!terminal || !linkSourceRef.current) {
        return
      }
      linkInteraction = installDashboardPreviewLinkInteraction(terminal, {
        getSettings: () => settingsRef.current,
        getSource: () => linkSourceRef.current,
        onForegroundOpen: () => browserForegroundRef.current,
        request: setLinkRequest,
        sendInput,
        defaultHandlers: linkDefaults
      })
    }
    const linkHandlers = (defaults: PreviewTerminalLinkHandler): PreviewTerminalLinkHandler => {
      linkDefaults = defaults
      return {
        activate: (event, uri, range) => linkInteraction?.handlers.activate(event, uri, range),
        hover: (event, uri, range) => linkInteraction?.handlers.hover?.(event, uri, range),
        leave: (event, uri, range) => linkInteraction?.handlers.leave?.(event, uri, range)
      }
    }
    // Why one read: the xterm's advertisement and its mirror must never disagree.
    const mountTerminalInput = terminalInputRef.current
    // Parse the same output as the pane so input policy sees the TUI’s negotiated kitty flags.
    const kittyKeyboardModes = new TerminalKittyKeyboardModeTracker({
      kittyKeyboard: previewAdvertisesKittyKeyboard(mountTerminalInput)
    })
    let refreshInFlight = false
    let refreshAgain = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    const pendingLivePayloads: Extract<TerminalPreviewDataPayload, { type: 'data' }>[] = []

    const boxFit = createPreviewBoxFit({ container, getTerminal: () => terminal })

    const gridClaim = createPreviewGridClaim({
      ptyId,
      container,
      getTerminal: () => terminal
    })
    // Box growth/shrink (window resize) changes the reachable grid.
    const boxResizeObserver =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            boxFit.schedule()
            gridClaim.schedule()
          })
    if (container.parentElement) {
      boxResizeObserver?.observe(container.parentElement)
    }
    boxResizeObserver?.observe(container)

    const writeReplayed = (chunk: string, onDone?: () => void, live = false): void => {
      standalone?.write(chunk, {
        live,
        onDone: () => {
          boxFit.schedule()
          onDone?.()
        }
      })
    }

    const writeLive = (payload: Extract<TerminalPreviewDataPayload, { type: 'data' }>): void => {
      if (!terminal) {
        pendingLivePayloads.push(payload)
        return
      }
      writeReplayed(
        payload.data,
        () => {
          if (!disposed) {
            void previewApi.ack(ptyId, payload.bytes)
          }
        },
        true
      )
    }

    const replayConnection = (
      connection: Awaited<ReturnType<typeof previewApi.connect>>,
      replaceExisting: boolean,
      requestRefresh: () => void
    ): void => {
      const snap = connection.snapshot!
      if (!terminal) {
        standalone = openStandaloneTerminal({
          container,
          options: buildPreviewTerminalOptions({
            settings: settingsRef.current,
            terminalInput: mountTerminalInput,
            macOptionIsMeta: macOptionAsAltRef.current === 'true',
            theme: appearanceRef.current.theme,
            appearance: {
              mode: appearanceRef.current.mode,
              forcedColors: appearanceRef.current.terminalForcedColors
            },
            cols: clamp(snap.cols ?? FALLBACK_COLS, 2, 500),
            rows: clamp(snap.rows ?? FALLBACK_ROWS, 2, 200),
            scrollback: PREVIEW_SCROLLBACK_BUFFER_ROWS
          }),
          kittyKeyboardModes,
          sessionKey: ptyId,
          sendInput: (data) =>
            linkInteraction ? linkInteraction.sendInput(data) : sendInput(data),
          ...(linkSourceRef.current ? { linkHandlers } : {}),
          answersQueries: false,
          getSettings: () => settingsRef.current,
          getMacOptionAsAlt: () => macOptionAsAltRef.current,
          getTerminalInput: () => terminalInputRef.current,
          requestClose: () => onRequestCloseRef.current?.()
        })
        if (!standalone) {
          return
        }
        terminal = standalone.terminal
        terminalRef.current = terminal
        installLinks()
      } else if (replaceExisting) {
        // Why: keep the old frame visible during capture, then atomically replace it once the authoritative snapshot arrives.
        terminal.resize(
          clamp(snap.cols ?? FALLBACK_COLS, 2, 500),
          clamp(snap.rows ?? FALLBACK_ROWS, 2, 200)
        )
        linkInteraction?.dispose()
        linkInteraction = null
        terminal.reset()
        installLinks()
      }
      replayPreviewConnectionSnapshot({
        snapshot: snap,
        replay: connection.replay,
        kittyKeyboardModes,
        write: (chunk, live) => writeReplayed(chunk, undefined, live)
      })
      for (const payload of pendingLivePayloads.splice(0)) {
        writeLive(payload)
      }
      if (connection.resyncRequired) {
        refreshAgain = false
        // Why: sustained output can overflow every capture; delay retries so recovery cannot spin two serializations per event-loop turn.
        writeReplayed('', () => {
          if (disposed || retryTimer) {
            return
          }
          retryTimer = setTimeout(() => {
            retryTimer = null
            requestRefresh()
          }, RESYNC_RETRY_DELAY_MS)
        })
      } else if (refreshAgain) {
        refreshAgain = false
        // Queue behind every replay write so replacement never clears a half-parsed frame.
        writeReplayed('', requestRefresh)
      }
      boxFit.schedule()
      gridClaim.schedule()
      if (autoFocusRef.current || pendingFocusRef.current) {
        pendingFocusRef.current = false
        terminal.focus()
      }
    }

    const releaseTerminal = (): void => {
      offData?.()
      offData = null
      linkInteraction?.dispose()
      linkInteraction = null
      standalone?.dispose()
      standalone = null
      terminal = null
      terminalRef.current = null
      void previewApi.unsubscribe(ptyId)
    }

    const setup = async (replaceExisting = false): Promise<void> => {
      if (refreshInFlight) {
        refreshAgain = true
        return
      }
      refreshInFlight = true
      // Why: a failed or absent transport must show the unavailable message, not a blank dialog.
      const connection = await previewApi
        .connect(ptyId, { scrollbackRows: PREVIEW_SCROLLBACK_ROWS })
        .catch(() => null)
      if (disposed) {
        return
      }
      if (!connection?.snapshot) {
        refreshInFlight = false
        setPtyGone(true)
        releaseTerminal()
        return
      }
      refreshInFlight = false
      if (!connection.resyncRequired && retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      replayConnection(connection, replaceExisting, () => void setup(true))
    }

    offData = previewApi.onData((payload) => {
      if (payload.ptyId !== ptyId) {
        return
      }
      if (payload.type === 'resync') {
        void setup(true)
        return
      }
      writeLive(payload)
    })

    void setup()

    return () => {
      disposed = true
      boxFit.dispose()
      if (retryTimer) {
        clearTimeout(retryTimer)
      }
      gridClaim.dispose()
      boxResizeObserver?.disconnect()
      releaseTerminal()
    }
  }, [
    ptyId,
    settings?.terminalFontSize,
    settings?.terminalFontFamily,
    settings?.terminalFontWeight,
    settings?.terminalFontWeightBold,
    settings?.terminalLineHeight,
    settings?.terminalLigatures
  ])

  useEffect(() => {
    if (focusRequest > 0) {
      const terminal = terminalRef.current
      pendingFocusRef.current = !terminal
      terminal?.focus()
    }
  }, [focusRequest])

  // Apply appearance, theme and OS Option-as-Alt changes without reconnecting the PTY or repainting its snapshot.
  useEffect(() => {
    const terminal = terminalRef.current
    if (!terminal) {
      return
    }
    Object.assign(
      terminal.options,
      buildPreviewLiveAppearanceOptions(settings, macOptionAsAlt === 'true', terminalTheme, {
        mode: terminalMode,
        forcedColors: terminalForcedColors
      })
    )
    syncPreviewTerminalLigatures(terminal, settings)
  }, [
    settings,
    terminalFontLoadKey,
    macOptionAsAlt,
    terminalTheme,
    terminalMode,
    terminalForcedColors
  ])

  return (
    // Fix the box to the viewport so snapshot geometry cannot resize the dialog; fit/clip the true PTY frame at its cursor end.
    <div
      data-agent-terminal-preview
      className={cn(
        'relative h-[calc(100vh-140px)] w-full overflow-hidden bg-background p-1.5',
        className
      )}
      style={terminalTheme?.background ? { backgroundColor: terminalTheme.background } : undefined}
    >
      {linkRequest ? (
        <LinkActionPopover
          request={linkRequest}
          onClose={(dismissed) =>
            setLinkRequest((current) => closeLinkActionRequest(current, dismissed))
          }
          onOpenSettings={onBrowserForeground ?? null}
        />
      ) : null}
      {ptyGone ? (
        <div className="absolute inset-0 flex items-center justify-center px-2.5 py-8 text-center text-[11px] text-muted-foreground">
          {terminalPreviewUnavailableMessage({ ptyId }, t)}
        </div>
      ) : null}
      <div
        aria-hidden={ptyGone || undefined}
        className={cn('flex h-full w-full items-end overflow-hidden', ptyGone && 'invisible')}
      >
        <div ref={containerRef} className="origin-bottom-left" />
      </div>
    </div>
  )
}
