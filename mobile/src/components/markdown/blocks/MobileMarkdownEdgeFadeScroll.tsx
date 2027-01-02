import { createContext, useCallback, useId, useRef, useState, type ReactNode } from 'react'
import {
  Platform,
  ScrollView,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { hexToRgb } from '#shared/color/rgba-contrast'
import { scrollsNearScreen } from './scrolls-near-screen'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import type { MarkdownStyles } from '../mobile-markdown-styles'

const SCROLL_EDGE_TOLERANCE = 2
const EDGE_FADE_WIDTH = 28
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes CSS overscrollBehaviorX through to DOM styles; only applied when Platform.OS === 'web'.
const WEB_TABLE_SCROLL_STYLE = { overscrollBehaviorX: 'contain' } as ViewStyle

function transparentColor(color: string): string {
  if (color.startsWith('#')) {
    const [r, g, b] = hexToRgb(color)
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return `rgba(${r}, ${g}, ${b}, 0)`
    }
  }
  return 'transparent'
}

function TableEdgeFade({
  edge,
  color
}: {
  edge: 'left' | 'right'
  color: string
}): React.JSX.Element {
  const localStyles = useThemedStyles(tableStylesSheet)
  const gradientId = `markdown-table-fade-${edge}-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const edgeStyle = edge === 'right' ? localStyles.edgeFadeRight : localStyles.edgeFadeLeft
  // Web uses CSS gradient to avoid WebView SVG url(#id) paint bugs across screens.
  if (Platform.OS === 'web') {
    return (
      <View
        pointerEvents="none"
        style={[
          localStyles.edgeFade,
          edgeStyle,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes CSS backgroundImage through to DOM styles; guarded by Platform.OS === 'web'.
          {
            backgroundImage: `linear-gradient(to ${edge}, ${transparentColor(color)} 0%, ${color} 100%)`
          } as ViewStyle
        ]}
      />
    )
  }
  return (
    <View pointerEvents="none" style={[localStyles.edgeFade, edgeStyle]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor={color} stopOpacity={edge === 'right' ? 0 : 1} />
            <Stop offset="1" stopColor={color} stopOpacity={edge === 'right' ? 1 : 0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
    </View>
  )
}

export const MarkdownTableContext = createContext(false)

/** Framed horizontal table scroll wrapper with edge fades when columns overflow the viewport. */
export function MobileMarkdownTable({
  styles,
  children
}: {
  styles: MarkdownStyles
  children: ReactNode
}): React.JSX.Element {
  return (
    <MobileMarkdownEdgeFadeScroll
      frameStyle={styles.tableFrame}
      contentContainerStyle={styles.tableScroll}
      fadeColor={String(styles.tableFade.backgroundColor)}
    >
      <MarkdownTableContext.Provider value>{children}</MarkdownTableContext.Provider>
    </MobileMarkdownEdgeFadeScroll>
  )
}

/** A horizontal scroll that fades at whichever edge hides more: a table's columns, a code block's
 *  long lines. `fadeColor` is the opaque ground under it. */
export function MobileMarkdownEdgeFadeScroll({
  frameStyle,
  contentContainerStyle,
  fadeColor,
  children
}: {
  frameStyle?: StyleProp<ViewStyle>
  contentContainerStyle?: StyleProp<ViewStyle>
  fadeColor: string
  children: ReactNode
}): React.JSX.Element {
  const localStyles = useThemedStyles(tableStylesSheet)
  const metricsRef = useRef({ containerWidth: 0, contentWidth: 0, scrollX: 0 })
  const [edges, setEdges] = useState({ left: false, right: false })

  const syncEdges = useCallback(() => {
    const { containerWidth, contentWidth, scrollX } = metricsRef.current
    const maxScrollX = containerWidth > 0 ? Math.max(0, contentWidth - containerWidth) : 0
    const clampedScrollX = Math.min(Math.max(0, scrollX), maxScrollX)
    const left = maxScrollX > SCROLL_EDGE_TOLERANCE && clampedScrollX > SCROLL_EDGE_TOLERANCE
    const right =
      maxScrollX > SCROLL_EDGE_TOLERANCE && maxScrollX - clampedScrollX > SCROLL_EDGE_TOLERANCE
    setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
  }, [])

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      metricsRef.current.containerWidth = event.nativeEvent.layout.width
      syncEdges()
    },
    [syncEdges]
  )

  const handleContentSizeChange = useCallback(
    (width: number) => {
      metricsRef.current.contentWidth = width
      syncEdges()
    },
    [syncEdges]
  )

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
      metricsRef.current.scrollX = contentOffset.x
      if (contentSize.width > 0) {
        metricsRef.current.contentWidth = contentSize.width
      }
      if (layoutMeasurement.width > 0) {
        metricsRef.current.containerWidth = layoutMeasurement.width
      }
      syncEdges()
    },
    [syncEdges]
  )

  return (
    <View style={[localStyles.frame, frameStyle]}>
      <ScrollView
        ref={scrollsNearScreen}
        horizontal
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={16}
        style={Platform.OS === 'web' ? WEB_TABLE_SCROLL_STYLE : undefined}
        contentContainerStyle={contentContainerStyle}
        onLayout={handleLayout}
        onContentSizeChange={handleContentSizeChange}
        onScroll={handleScroll}
        onScrollEndDrag={handleScroll}
        onMomentumScrollEnd={handleScroll}
      >
        {children}
      </ScrollView>
      {edges.left ? <TableEdgeFade edge="left" color={fadeColor} /> : null}
      {edges.right ? <TableEdgeFade edge="right" color={fadeColor} /> : null}
    </View>
  )
}

const tableStylesSheet = themedStyleSheet(() => ({
  frame: {
    position: 'relative'
  },
  edgeFade: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: EDGE_FADE_WIDTH
  },
  edgeFadeLeft: { left: 0 },
  edgeFadeRight: { right: 0 }
}))
