import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import type { BrowserViewportPresetId } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  browserViewportPresetToOverride,
  getBrowserViewportPreset
} from '../../../../../../shared/browser/guest-lifecycle/browser-viewport-presets'
import {
  applyViewportPresetSizeStyles,
  readBrowserPageViewportScrollState
} from '../../host-guest/viewport/browser-page-viewport'
import { useBrowserPageViewportScrollReporting } from '../../host-guest/viewport/use-browser-page-viewport-scroll-reporting'
import { useBrowserPageAgentViewport } from '../../host-guest/viewport/browser-page-agent-viewport'

/** Sends the page's preset to its guest (main keeps an agent's viewport); CDP overrides don't survive a cross-origin load, so callers reapply on dom-ready. */
function applyClientHostedBrowserViewportOverride(
  browserPageId: string,
  presetId: BrowserViewportPresetId | null,
  scroller: HTMLElement | null,
  trigger: 'attach' | 'load'
): void {
  const preset = getBrowserViewportPreset(presetId)
  // A remount must not clear what the retained guest still shows; a load clears metrics a same-origin navigation would keep.
  if (!preset && trigger === 'attach') {
    return
  }
  const override = preset ? browserViewportPresetToOverride(preset) : null
  void window.api.browser
    .setViewportOverride({ browserPageId, override, reapplyOnLoad: true })
    .then(() => {
      // Main drops wheel bounds on a size change, and a reapplied size resizes nothing that would re-report them.
      if (scroller?.isConnected) {
        window.api.browser.reportViewportScrollState?.({
          browserPageId,
          state: readBrowserPageViewportScrollState(scroller)
        })
      }
    })
    .catch(() => {})
}

/** Sizes the page box to its viewport preset as a local page's box is sized, and pans it like one. */
export function useClientHostedBrowserPageViewport(
  browserPageId: string,
  presetId: BrowserViewportPresetId | null
): {
  scrollerRef: RefObject<HTMLDivElement | null>
  /** The box the guest attaches to: the scroller's size, or the preset's. Refs, so the guest attaches in the pane's first commit. */
  contentRef: RefObject<HTMLDivElement | null>
  scroller: HTMLDivElement | null
  content: HTMLDivElement | null
  applyOverride: (trigger: 'attach' | 'load') => void
} {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const presetIdRef = useRef(presetId)
  const [elements, setElements] = useState<{
    scroller: HTMLDivElement | null
    content: HTMLDivElement | null
  }>({ scroller: null, content: null })
  const agentViewport = useBrowserPageAgentViewport(browserPageId)
  const preset = getBrowserViewportPreset(presetId)
  const boxWidth = agentViewport?.width ?? preset?.width ?? null
  const boxHeight = agentViewport?.height ?? preset?.height ?? null
  useLayoutEffect(() => {
    presetIdRef.current = presetId
  }, [presetId])
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const content = contentRef.current
    if (!scroller || !content) {
      return
    }
    // An agent's viewport sizes the box ahead of the preset, as on a local page.
    applyViewportPresetSizeStyles(
      { scroller, content },
      boxWidth !== null && boxHeight !== null ? { width: boxWidth, height: boxHeight } : null
    )
  }, [boxWidth, boxHeight])
  useLayoutEffect(
    () => setElements({ scroller: scrollerRef.current, content: contentRef.current }),
    []
  )
  useBrowserPageViewportScrollReporting(browserPageId, elements.scroller, presetId)
  useEffect(() => {
    // Main sends these only while a preset outsizes the pane.
    const subscribe = window.api.ui.onScrollBrowserPage
    if (!subscribe || !elements.scroller) {
      return
    }
    const scroller = elements.scroller
    return subscribe((event) => {
      if (event.browserPageId === browserPageId) {
        scroller.scrollLeft += event.deltaX
        scroller.scrollTop += event.deltaY
      }
    })
  }, [browserPageId, elements.scroller])
  const applyOverride = useCallback(
    (trigger: 'attach' | 'load') =>
      applyClientHostedBrowserViewportOverride(
        browserPageId,
        presetIdRef.current,
        scrollerRef.current,
        trigger
      ),
    [browserPageId]
  )
  return {
    scrollerRef,
    contentRef,
    scroller: elements.scroller,
    content: elements.content,
    applyOverride
  }
}

/** The scroller and preset-sized box the guest attaches to; children such as the drawing screenshot share the guest's box. */
export function ClientHostedBrowserPageBox({
  scrollerRef,
  contentRef,
  elevated = false,
  children
}: {
  scrollerRef: RefObject<HTMLDivElement | null>
  contentRef: RefObject<HTMLDivElement | null>
  /** Lift above the body-mounted webview host while an in-box drawing overlay owns pointer input. */
  elevated?: boolean
  children?: ReactNode
}): React.JSX.Element {
  return (
    <div
      ref={scrollerRef}
      data-browser-page-scroller=""
      className={
        elevated
          ? 'scrollbar-sleek absolute inset-0 z-[5] isolate overflow-hidden'
          : 'scrollbar-sleek absolute inset-0 isolate overflow-hidden'
      }
    >
      <div ref={contentRef} className="relative mx-auto">
        {children}
      </div>
    </div>
  )
}
