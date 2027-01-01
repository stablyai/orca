import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react'
import { View, type ViewStyle } from 'react-native'
import { useNavRail } from '../../layout/nav-rail'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { GLASS_ON } from '../glass/glass-surface'
import {
  CHAT_UNDER,
  CHAT_UNDER_EVENT,
  fitListUnder,
  isChat,
  listFor,
  screenOf,
  type Header
} from './list-under-bar.web'

const FULL_AFTER_PX = 12
// Measured in Settings over black, white and coloured rows.
const SHEET = {
  dark: {
    backgroundColor: 'rgba(16, 17, 19, 0.75)',
    boxShadow: '0 0.5px 0 rgba(255, 255, 255, 0.06)'
  },
  light: {
    backgroundColor: 'rgba(250, 251, 253, 0.78)',
    boxShadow: '0 0.5px 0 rgba(0, 0, 0, 0.08)'
  }
} as const
/** Beside the side strip it is the page's own colour, so the sheet ends at the strip without a seam. */
const besideRail = (ground: string) => ({
  backgroundColor: `${ground}f0`,
  boxShadow: 'none'
})
const ABOVE = '--above-bar'

type Edge = {
  bar: HTMLElement
  list: HTMLElement | null
  /** Set while the list runs under it. */
  header: Header | null
  stop: () => void
}

/** A chat takes itself out from under the bar when something comes in between. */
const staysUnder = (list: HTMLElement): boolean => !isChat(list) || CHAT_UNDER in list.dataset

/** How much of the list is up behind the bar; a chat scrolls back from its end, so its offsets run negative. */
const passedUnder = (list: HTMLElement): number =>
  isChat(list) ? list.scrollHeight - list.clientHeight + list.scrollTop : list.scrollTop

/** Back to its own background, before the list under it changes or the theme does. */
function fill({ header }: Edge): void {
  for (const box of header?.boxes ?? []) {
    box.style.backgroundColor = ''
  }
}

/**
 * iOS 27's scroll edge: rows run on under the bar, dimmed and blurred by one even sheet that ends on
 * a clean line, more blurred the further up they go. Drawn inside the bar; it finds the list beside it from the first touch and
 * follows it without a render per scroll.
 */
export function ScrollEdge({ ground }: { ground: string }): ReactNode {
  const scheme = useMobileColorScheme()
  const inRail = useNavRail()
  const layer = useRef<HTMLElement | null>(null)
  const edge = useRef<Edge | null>(null)
  const draw = useCallback(() => {
    const now = edge.current
    if (!now || !layer.current) {
      return
    }
    const list = now.list && now.list.clientHeight > 0 && staysUnder(now.list) ? now.list : null
    const shown = Math.min(Math.max((list ? passedUnder(list) : 0) / FULL_AFTER_PX, 0), 1)
    layer.current.style.opacity = String(shown)
    // An invisible blur still costs its full price every frame.
    layer.current.style.visibility = shown > 0 ? 'visible' : 'hidden'
    // Opaque again once nothing is under it, so a screen swapped in starts on a plain bar.
    for (const box of now.header?.boxes ?? []) {
      box.style.backgroundColor = list ? 'transparent' : ''
    }
    layer.current.style.setProperty(ABOVE, `${now.header?.above ?? 0}px`)
  }, [])
  const ref = useCallback(
    (node: unknown) => {
      edge.current?.stop()
      edge.current = null
      layer.current = node instanceof HTMLElement ? node : null
      const bar = layer.current?.parentElement
      const screen = bar ? screenOf(bar) : null
      if (!layer.current || !bar || !screen) {
        return
      }
      const fit = (now: Edge, list: HTMLElement) => {
        fill(now)
        now.header = fitListUnder(list, bar)
        draw()
      }
      // The bar changes height as a filter row comes in, the list as a notice opens between them.
      // A list's content box is the same under the bar as below it, so fitting it can't loop.
      const resized = new ResizeObserver(() => {
        const now = edge.current
        // A hidden screen measures zero, and is fitted when it shows again.
        if (now?.list && now.list.clientHeight > 0) {
          fit(now, now.list)
        }
      })
      const take = (event: Event) => {
        const now = edge.current
        const list = listFor(event.target, bar)
        if (!now || !list) {
          return
        }
        if (list === now.list && now.header) {
          draw()
          return
        }
        if (list !== now.list) {
          if (now.list) {
            resized.unobserve(now.list)
          }
          resized.observe(list)
          now.list = list
        }
        fit(now, list)
      }
      const options = { capture: true, passive: true } as const
      const events = ['pointerdown', 'wheel', 'scroll', CHAT_UNDER_EVENT] as const
      for (const name of events) {
        // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- `stop` below removes it, and this ref calls that when the node goes.
        screen.addEventListener(name, take, options)
      }
      resized.observe(bar)
      edge.current = {
        bar,
        list: null,
        header: null,
        stop: () => {
          resized.disconnect()
          for (const name of events) {
            screen.removeEventListener(name, take, options)
          }
        }
      }
    },
    [draw]
  )
  useLayoutEffect(() => {
    const now = edge.current
    if (now && layer.current) {
      fill(now)
      draw()
    }
  }, [scheme, draw])
  // A list swapped for another starts at its top and sends no scroll.
  useLayoutEffect(draw)
  return GLASS_ON ? (
    <View
      ref={ref}
      pointerEvents="none"
      aria-hidden
      style={[LAYER, inRail ? besideRail(ground) : SHEET[scheme]]}
    >
      <View style={DEEPER} />
    </View>
  ) : null
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes calc(), masks and backdropFilter through as CSS; ViewStyle doesn't name them.
const LAYER = {
  position: 'absolute',
  // Under the bar's own title and buttons, over its background.
  zIndex: -1,
  left: 0,
  right: 0,
  top: `calc(var(${ABOVE}, 0px) * -1)`,
  height: `calc(100% + var(${ABOVE}, 0px))`,
  opacity: 0,
  visibility: 'hidden',
  backdropFilter: 'blur(3px) saturate(1.6)'
} as unknown as ViewStyle
const UPWARD = 'linear-gradient(to top, transparent 15%, #000 75%)'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
const DEEPER = {
  position: 'absolute',
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
  backdropFilter: 'blur(9px)',
  maskImage: UPWARD,
  WebkitMaskImage: UPWARD
} as unknown as ViewStyle
