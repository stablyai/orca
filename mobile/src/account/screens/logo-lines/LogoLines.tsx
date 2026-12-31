import { useIsFocused } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Image, StyleSheet, View } from 'react-native'
import { WebView } from 'react-native-webview'
import { OrcaLogo } from '../../../components/icons/OrcaLogo'
import { MobileEdgeFade } from '../../../components/list/MobileEdgeFade'
import { useAppInForeground } from '../../../home/use-app-in-foreground'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { useMobileColorScheme, useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { logoLinesHtml } from './logo-lines-html'

export const LOGO_LINES_ART = { width: 640, height: 620 } as const
const MARK = { left: 155, top: 195.04, height: 209.92 } as const
/** The lines come to rest when nobody has touched the page for this long. */
const RESTS_AFTER_MS = 30_000

const INLINE_ORIGINS = ['about:blank']

/**
 * The Orca mark in a slow current. A still picture shows at once and stays for Reduce Motion; the moving
 * lines take its place once a small WebView has drawn them, and rest while nobody can see them or
 * touches the page.
 */
export function LogoLines({
  width,
  height,
  scale,
  touches
}: {
  width: number
  height: number
  scale: number
  /** How often the page has been touched; each touch sets them moving again. */
  touches: number
}) {
  const colors = useMobileColors()
  const dark = useMobileColorScheme() === 'dark'
  const reduceMotion = useReduceMotion()
  const seen = useAppInForeground(useIsFocused())
  const web = useRef<WebView>(null)
  const [live, setLive] = useState(false)
  const source = useMemo(
    () => ({
      html: logoLinesHtml({ ink: dark ? 0.98 : 0.04, page: dark ? 10 / 255 : 245 / 255, scale })
    }),
    [dark, scale]
  )
  useEffect(() => {
    if (!live) {
      return undefined
    }
    const run = (on: boolean) =>
      web.current?.injectJavaScript(`window.orcaRun&&window.orcaRun(${on});true;`)
    run(seen)
    if (!seen) {
      return undefined
    }
    const rest = setTimeout(() => run(false), RESTS_AFTER_MS)
    return () => clearTimeout(rest)
  }, [live, seen, touches])
  const left = width / 2 - (LOGO_LINES_ART.width / 2) * scale
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.box, { width, height }]}
    >
      {live && !reduceMotion ? null : (
        <Image
          source={require('../../../../assets/logo-lines/still.webp')}
          fadeDuration={0}
          tintColor={colors.textPrimary}
          style={[
            styles.box,
            { left, width: LOGO_LINES_ART.width * scale, height: LOGO_LINES_ART.height * scale }
          ]}
        />
      )}
      {reduceMotion ? null : (
        <WebView
          key={dark ? 'dark' : 'light'}
          ref={web}
          source={source}
          originWhitelist={INLINE_ORIGINS}
          onMessage={(event) => setLive(event.nativeEvent.data === 'drawn')}
          onRenderProcessGone={() => setLive(false)}
          onContentProcessDidTerminate={() => setLive(false)}
          cacheEnabled={false}
          setSupportMultipleWindows={false}
          allowFileAccess={false}
          scrollEnabled={false}
          textZoom={100}
          style={[StyleSheet.absoluteFill, styles.web, { opacity: live ? 1 : 0 }]}
        />
      )}
      <MobileEdgeFade edge="bottom" size={70} color={colors.groupedPage} />
      <View style={[styles.box, { left: left + MARK.left * scale, top: MARK.top * scale }]}>
        <OrcaLogo size={MARK.height * scale} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  box: { position: 'absolute', overflow: 'hidden' },
  web: { backgroundColor: 'transparent' }
})
