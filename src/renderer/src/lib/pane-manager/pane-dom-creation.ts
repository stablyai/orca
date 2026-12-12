import { SearchAddon } from '@xterm/addon-search'
import { SerializeAddon } from '@xterm/addon-serialize'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import {
  Terminal,
  type ILink,
  type ITerminalInitOnlyOptions,
  type ITerminalOptions
} from '@xterm/xterm'

import { translate } from '@/i18n/i18n'
import { createWrappedTerminalHttpLinkProvider } from '../../components/terminal-pane/links/http/wrapped-terminal-http-link-provider'
import { TERMINAL_HTTP_URL_REGEX } from '../../../../shared/terminal/links/terminal-http-url-extraction'
import type { TerminalLeafId } from '../../../../shared/workspace-layout/stable-pane-id'
import type { DragReorderCallbacks, DragReorderState } from './pane-layout/pane-drag-reorder'
import { attachPaneDrag } from './pane-layout/pane-drag-pointer'
import type { ManagedPaneInternal, PaneManagerOptions } from './pane-manager-types'
import {
  PANE_TERMINAL_VT_EXTENSIONS,
  PANE_TERMINAL_WINDOW_OPTIONS,
  buildDefaultTerminalOptions
} from './pane-terminal-options'
import { shouldFocusTerminalFromPanePointerDown } from './pane-focus/pane-pointer-focus'
import { ENABLE_WEBGL_RENDERER } from './terminal-rendering/pane-webgl-renderer'
import { installGuardedLinkProviderRegistration } from './terminal-input/terminal-link-provider-guard'
import { installWindowsCtrlAltChordRepair } from './terminal-protocol/terminal-windows-ctrl-alt-chord-classification'
import { installTerminalMouseEncodingTracker } from './terminal-protocol/terminal-mouse-encoding-tracker'
import { StableCellFitAddon } from './terminal-fit/terminal-stable-cell-fit-addon'

function defaultLinkTooltipText(uri: string, openLinkHint: string): string {
  return `${uri} (${openLinkHint})`
}

export function createPaneDOM(
  id: number,
  leafId: TerminalLeafId,
  options: PaneManagerOptions,
  dragState: DragReorderState,
  dragCallbacks: DragReorderCallbacks,
  onPointerDown: (id: number, options?: { focusTerminal?: boolean }) => void,
  onMouseEnter: (id: number, event: MouseEvent) => void
): ManagedPaneInternal {
  const container = document.createElement('div')
  container.className = 'pane'
  container.dataset.paneId = String(id)
  container.dataset.leafId = leafId

  // Why: CSS owns baseline xterm geometry so title offsets do not race safeFit().
  const xtermContainer = document.createElement('div')
  xtermContainer.className = 'xterm-container'
  container.appendChild(xtermContainer)

  const userOpts = options.terminalOptions?.(id) ?? {}
  const defaultOpts = buildDefaultTerminalOptions()
  const terminalOpts: ITerminalOptions & ITerminalInitOnlyOptions = {
    ...defaultOpts,
    ...userOpts,
    vtExtensions: {
      ...defaultOpts.vtExtensions,
      ...userOpts.vtExtensions,
      ...PANE_TERMINAL_VT_EXTENSIONS
    },
    windowOptions: { ...userOpts.windowOptions, ...PANE_TERMINAL_WINDOW_OPTIONS }
  }

  if (Terminal.strings) {
    Terminal.strings.promptLabel = translate('terminal.inputAriaLabel', 'Terminal input')
  }
  const terminal = new Terminal(terminalOpts)
  // Mouse-reporting TUIs can put clickable controls in the first terminal row.
  let mouseTracking = false
  terminal.onWriteParsed(() => {
    const nextMouseTracking = terminal.modes.mouseTrackingMode !== 'none'
    if (nextMouseTracking !== mouseTracking) {
      mouseTracking = nextMouseTracking
      container.toggleAttribute('data-mouse-tracking', mouseTracking)
    }
  })
  // Contain every provider’s synchronous provideLinks errors, including pathological web-links RangeError, before they reach window.onerror and terminate the renderer.
  installGuardedLinkProviderRegistration(terminal)
  installWindowsCtrlAltChordRepair(terminal)
  // Why here: the tracker must see every byte, including the first snapshot replay.
  const mouseEncodingTrackerDisposable = installTerminalMouseEncodingTracker(terminal)
  const fitAddon = new StableCellFitAddon()
  const unicode11Addon = new Unicode11Addon()
  // Lazily instantiate SearchAddon and SerializeAddon on first access so idle panes skip addon setup.
  let loadedSearchAddon: SearchAddon | null = null
  let loadedSerializeAddon: SerializeAddon | null = null
  // Reject late tooltip results after hover changes so they cannot overwrite the current link.
  let linkTooltipHoverToken = 0

  const linkTooltip = document.createElement('div')
  // Keep tooltip corner geometry in terminal.css rather than drifting inline padding/offsets.
  linkTooltip.className = 'pane-link-tooltip xterm-hover'
  linkTooltip.style.display = 'none'

  const dragHandle = document.createElement('div')
  dragHandle.className = 'pane-drag-handle'
  container.appendChild(dragHandle)
  const paneDragCleanup = attachPaneDrag(dragHandle, id, dragState, dragCallbacks)

  const linkHandlers = {
    activate: (event, uri) => options.onLinkClick?.(id, event, uri),
    hover: (_event, uri) => {
      if (uri) {
        linkTooltipHoverToken += 1
        const hoverToken = linkTooltipHoverToken
        const openLinkHint = options.linkOpenHint(id)
        linkTooltip.textContent = defaultLinkTooltipText(uri, openLinkHint)
        linkTooltip.style.display = ''
        const formatted = options.formatLinkTooltip?.(id, uri, openLinkHint)
        if (formatted && typeof formatted === 'object' && 'then' in formatted) {
          void formatted.then(
            (nextText) => {
              if (hoverToken === linkTooltipHoverToken && nextText) {
                linkTooltip.textContent = nextText
              }
            },
            () => undefined
          )
        } else if (formatted) {
          linkTooltip.textContent = formatted
        }
      }
    },
    leave: () => {
      linkTooltipHoverToken += 1
      linkTooltip.style.display = 'none'
    }
  } satisfies Pick<ILink, 'activate' | 'hover' | 'leave'>
  if (options.onLinkClick) {
    terminal.registerLinkProvider(createWrappedTerminalHttpLinkProvider(terminal, linkHandlers))
  }
  const webLinksAddon = new WebLinksAddon(options.onLinkClick ? linkHandlers.activate : undefined, {
    ...linkHandlers,
    urlRegex: TERMINAL_HTTP_URL_REGEX
  })

  const panePointerDownHandler = (event: PointerEvent): void => {
    onPointerDown(id, {
      focusTerminal: shouldFocusTerminalFromPanePointerDown(event.target)
    })
  }
  const paneMouseEnterHandler = (event: MouseEvent): void => onMouseEnter(id, event)

  const pane: ManagedPaneInternal = {
    id,
    leafId,
    stablePaneId: leafId,
    terminal,
    container,
    xtermContainer,
    linkTooltip,
    terminalTuiScrollSensitivity: options.terminalTuiScrollSensitivity,
    terminalGpuAcceleration: options.terminalGpuAcceleration ?? 'auto',
    gpuRenderingEnabled: ENABLE_WEBGL_RENDERER,
    webglAttachmentDeferred: false,
    webglDisabledAfterContextLoss: false,
    webglRebuildDeferred: false,
    hasComplexScriptOutput: false,
    fitAddon,
    fitResizeObserver: null,
    pendingInitialFitRafId: null,
    pendingWebglRefreshRafId: null,
    pendingObservedFitRafId: null,
    get searchAddon(): SearchAddon {
      if (!loadedSearchAddon) {
        loadedSearchAddon = new SearchAddon()
        terminal.loadAddon(loadedSearchAddon)
      }
      return loadedSearchAddon
    },
    get serializeAddon(): SerializeAddon {
      if (!loadedSerializeAddon) {
        loadedSerializeAddon = new SerializeAddon()
        terminal.loadAddon(loadedSerializeAddon)
      }
      return loadedSerializeAddon
    },
    disposeLazyAddons: () => {
      if (loadedSearchAddon) {
        try {
          loadedSearchAddon.dispose()
        } catch {}
        loadedSearchAddon = null
      }
      if (loadedSerializeAddon) {
        try {
          loadedSerializeAddon.dispose()
        } catch {}
        loadedSerializeAddon = null
      }
    },
    unicode11Addon,
    webLinksAddon,
    webglAddon: null,
    ligaturesAddon: null,
    imageAddon: null,
    imageAttachmentDeferred: false,
    panePointerDownHandler,
    paneMouseEnterHandler,
    paneDragCleanup,
    imeCandidateAnchorCleanup: null,
    focusClassSyncCleanup: null,
    domBlockFillCleanup: null,
    terminalScrollIntentDisposable: null,
    mouseEncodingTrackerDisposable,
    linkifierMouseLeaveResetDisposable: null,
    arabicShapingJoinerCleanup: null,
    pendingSplitScrollState: null,
    pendingSplitScrollRafIds: [],
    pendingSplitScrollTimerId: null,
    pendingSplitScrollBufferDisposable: null,
    debugLabel: options.debugLabel ?? null
  }

  container.addEventListener('pointerdown', panePointerDownHandler)
  container.addEventListener('mouseenter', paneMouseEnterHandler)

  return pane
}
