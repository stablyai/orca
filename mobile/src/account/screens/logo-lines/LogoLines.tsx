import { useEffect, useImperativeHandle, useMemo, useRef, useState, type RefObject } from 'react'
import { Image, StyleSheet, useWindowDimensions, View } from 'react-native'
import { WebView } from 'react-native-webview'
import { OrcaLogo } from '../../../components/icons/OrcaLogo'
import { MobileEdgeFade } from '../../../components/list/MobileEdgeFade'
import { useAppInForeground } from '../../../home/use-app-in-foreground'
import { useAppScreenFocused } from '../../../navigation/use-app-screen-focus'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { logoLinesHtml } from './logo-lines-html'
import { LOGO_LINES_ART, type LogoLinesPlace } from './place-logo-lines'

const MARK = { left: 155, top: 195.04, height: 209.92 } as const
const SIDE_FADE = 90
/** The lines come to rest when nobody has touched the page for this long. */
const MOVES_FOR_S = 30
const INLINE_ORIGINS = ['about:blank']

/** Makes the lines move for a while, where they can. */
export type MoveLines = () => void

/** The Orca mark in a slow current: a still picture, which the moving lines cover once they are drawn. */
export function LogoLines({
  place,
  moveRef
}: {
  place: LogoLinesPlace
  moveRef: RefObject<MoveLines | null>
}) {
  const colors = useMobileColors()
  const screen = useWindowDimensions()
  const reduceMotion = useReduceMotion()
  const { scale, left, top, width, height } = place
  const html = useMemo(
    () => logoLinesHtml({ ink: colors.textPrimary, page: colors.groupedPage, scale }),
    [colors, scale]
  )
  const artLeft = (width - LOGO_LINES_ART.width * scale) / 2
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.box, { left, top, width, height }]}
    >
      <Image
        source={require('../../../../assets/logo-lines/still.webp')}
        fadeDuration={0}
        tintColor={colors.textPrimary}
        style={[
          styles.box,
          {
            left: artLeft,
            width: LOGO_LINES_ART.width * scale,
            height: LOGO_LINES_ART.height * scale
          }
        ]}
      />
      {reduceMotion ? null : <MovingLines key={html} html={html} moveRef={moveRef} />}
      <MobileEdgeFade edge="bottom" size={70} color={colors.groupedPage} />
      {width < screen.width ? (
        <>
          <MobileEdgeFade edge="left" size={SIDE_FADE} color={colors.groupedPage} />
          <MobileEdgeFade edge="right" size={SIDE_FADE} color={colors.groupedPage} />
        </>
      ) : null}
      <View style={[styles.box, { left: artLeft + MARK.left * scale, top: MARK.top * scale }]}>
        <OrcaLogo size={MARK.height * scale} />
      </View>
    </View>
  )
}

/** Its page starts still, moves only when told to, and comes to rest by itself. */
function MovingLines({ html, moveRef }: { html: string; moveRef: RefObject<MoveLines | null> }) {
  const web = useRef<WebView>(null)
  const seen = useAppInForeground(useAppScreenFocused())
  const [page, setPage] = useState<'loading' | 'drawn' | 'gone'>('loading')
  const source = useMemo(() => ({ html }), [html])
  const moves = page === 'drawn' && seen
  useImperativeHandle(
    moveRef,
    () => () => {
      if (moves) {
        web.current?.injectJavaScript(`orcaMove(${MOVES_FOR_S});true;`)
      }
    },
    [moves]
  )
  useEffect(() => {
    if (page === 'drawn') {
      web.current?.injectJavaScript(`orcaMove(${seen ? MOVES_FOR_S : 0});true;`)
    }
  }, [page, seen])
  // A page that is gone has to leave the screen too; the still picture stays.
  return page === 'gone' ? null : (
    <WebView
      ref={web}
      source={source}
      originWhitelist={INLINE_ORIGINS}
      onMessage={(event) => setPage(event.nativeEvent.data === 'drawn' ? 'drawn' : 'gone')}
      onRenderProcessGone={() => setPage('gone')}
      onContentProcessDidTerminate={() => setPage('gone')}
      cacheEnabled={false}
      setSupportMultipleWindows={false}
      allowFileAccess={false}
      scrollEnabled={false}
      textZoom={100}
      style={[StyleSheet.absoluteFill, styles.web, { opacity: page === 'drawn' ? 1 : 0 }]}
    />
  )
}

const styles = StyleSheet.create({
  box: { position: 'absolute', overflow: 'hidden' },
  web: { backgroundColor: 'transparent' }
})
