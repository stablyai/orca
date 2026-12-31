import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { StyleSheet, View, type RefreshControlProps, type ViewStyle } from 'react-native'
import { Hourglass, LoaderCircle } from 'lucide-react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion.web'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { UNDER_BAR } from '../nav-bar/list-under-bar.web'
import { PULL_HOLD, PULL_SPINNER_SIZE } from './page-pull-motion'
import { attachPullToRefresh, type PullToRefreshProps } from './page-pull-to-refresh'

function element(node: unknown): HTMLElement | null {
  return node instanceof HTMLElement ? node : null
}

/**
 * react-native-web's ScrollView renders its `refreshControl` around the scroller (as Android
 * does), handing it the scroller's style; this one draws the pull on top of that.
 */
export function RefreshControl({
  refreshing,
  onRefresh,
  enabled = true,
  tintColor,
  colors,
  progressBackgroundColor: _progressBackgroundColor,
  progressViewOffset: _progressViewOffset,
  size: _size,
  title: _title,
  titleColor: _titleColor,
  style,
  children,
  ...rest
}: RefreshControlProps): React.JSX.Element {
  const palette = useMobileColors()
  const reduceMotion = useReduceMotion()
  const root = useRef<HTMLElement | null>(null)
  const indicator = useRef<HTMLElement | null>(null)
  const glyph = useRef<HTMLElement | null>(null)
  const latest = useRef({ refreshing, onRefresh, enabled })
  const control = useRef<ReturnType<typeof attachPullToRefresh> | null>(null)
  const setRoot = useCallback((node: unknown) => {
    root.current = element(node)
  }, [])
  const setIndicator = useCallback((node: unknown) => {
    indicator.current = element(node)
  }, [])
  const setGlyph = useCallback((node: unknown) => {
    glyph.current = element(node)
  }, [])

  useLayoutEffect(() => {
    latest.current = { refreshing, onRefresh, enabled }
    control.current?.sync()
  })

  useEffect(() => {
    if (root.current === null || indicator.current === null || glyph.current === null) {
      return undefined
    }
    const props: PullToRefreshProps = {
      refreshing: () => latest.current.refreshing,
      enabled: () => latest.current.enabled,
      onRefresh: () => latest.current.onRefresh?.()
    }
    const attached = attachPullToRefresh(
      { root: root.current, indicator: indicator.current, glyph: glyph.current },
      props
    )
    control.current = attached
    return () => {
      control.current = null
      attached.detach()
    }
  }, [])

  const color =
    typeof tintColor === 'string'
      ? tintColor
      : typeof colors?.[0] === 'string'
        ? colors[0]
        : palette.textSecondary
  const Glyph = reduceMotion ? Hourglass : LoaderCircle
  return (
    <View ref={setRoot} style={style} {...rest}>
      {children}
      <View ref={setIndicator} aria-hidden style={[styles.indicator, BELOW_BAR]}>
        <View ref={setGlyph}>
          <Glyph size={PULL_SPINNER_SIZE} color={color} strokeWidth={2} />
        </View>
      </View>
    </View>
  )
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes var() through as CSS; ViewStyle only names numbers and percentages.
const BELOW_BAR = { top: `var(${UNDER_BAR}, 0px)` } as unknown as ViewStyle

const styles = StyleSheet.create({
  indicator: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: PULL_HOLD,
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 0,
    pointerEvents: 'none'
  }
})
