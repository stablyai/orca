import { ChevronLeft, ExternalLink, Monitor, Smartphone } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Alert, Platform, StyleSheet, View } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { MotionView } from '../components/motion/css-transition'
import { MOTION_ROLES } from '../components/motion/motion-roles'
import { useMotionState } from '../components/motion/page-motion'
import { EASE_OUT } from '../components/motion/sheet-motion-values'
import { useShownAfter } from '../components/motion/use-shown-after'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { backOrHome } from '../host-route-exit'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { openExternalLink } from '../platform/external-links/external-link'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { asksForPhoneWidth } from './artifact-phone-layout'

// How long a page may go without another byte; a large one on a slow connection takes longer in all.
const STALL_TIMEOUT_MS = 20_000
// A page already in waits this long at most for its layout, then shows as it is.
const LAYOUT_TIMEOUT_MS = 1_000
const { crossfadeMs } = MOTION_ROLES.contentSwap

// Resize the live document so switching layouts keeps form values and interactive charts, and answer once it is drawn.
function viewportScript(wide: boolean) {
  const viewport = wide ? 'width=1280' : 'width=device-width, initial-scale=1'
  return `(function(){
    const tag = document.querySelector('meta[name="viewport"]');
    if (tag && document.querySelector('iframe')) {
      tag.content = '${viewport}, maximum-scale=5, user-scalable=yes';
    }
    requestAnimationFrame(() => requestAnimationFrame(() => window.ReactNativeWebView.postMessage('')));
  })();true;`
}

/** One shared artifact, on a screen of its own. */
export function ArtifactViewer({
  shareUrl,
  title,
  html
}: {
  shareUrl: string
  title: string
  /** Someone's own HTML, which may be laid out for a computer. */
  html: boolean
}) {
  const t = useMobileTranslation()
  const router = useRouter()
  const colors = useMobileColors()
  const insets = useSafeAreaInsets()
  const ref = useRef<WebView>(null)
  // Null until the page has said which width it was made for.
  const [wide, setWide] = useState(html ? null : false)
  const [state, setState] = useState<'loading' | 'loaded' | 'ready' | 'failed'>('loading')
  const [progress, setProgress] = useState(0)
  const preview = new URL(shareUrl)
  preview.searchParams.set('embed', '1')
  const uri = preview.toString()

  const live = state !== 'failed'
  useEffect(() => {
    if (!html || !live) {
      return undefined
    }
    const reading = new AbortController()
    asksForPhoneWidth(uri, reading.signal).then(
      (phone) => setWide((known) => known ?? !phone),
      // Unread, it opens at a computer's width once the page is in.
      () => {}
    )
    return () => reading.abort()
  }, [html, live, uri])

  useEffect(() => {
    if (state === 'loading') {
      const timer = setTimeout(() => setState('failed'), STALL_TIMEOUT_MS)
      return () => clearTimeout(timer)
    }
    if (state === 'loaded') {
      const timer = setTimeout(() => {
        setWide((known) => known ?? true)
        setState('ready')
      }, LAYOUT_TIMEOUT_MS)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [state, progress])

  const inPage = state === 'loaded' || state === 'ready'
  useEffect(() => {
    if (inPage && wide !== null) {
      ref.current?.injectJavaScript(viewportScript(wide))
    }
  }, [inPage, wide])

  const ready = state === 'ready'
  const cover = useMotionState(
    { opacity: ready ? 0 : 1 },
    { duration: crossfadeMs, curve: EASE_OUT }
  )
  const uncovered = useShownAfter(ready, crossfadeMs)

  const open = async () => {
    if (!(await openExternalLink(shareUrl))) {
      Alert.alert(t('artifacts.openError', 'Couldn’t open the link'))
    }
  }
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.bgBase,
        paddingTop: insets.top,
        paddingBottom: insets.bottom
      }}
    >
      <NavBar
        title={title}
        subtitle={preview.hostname}
        leading={
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('artifacts.back', 'Back to artifacts')}
            onPress={() => backOrHome(router)}
          />
        }
        trailing={
          <>
            <NavBarButton
              icon={wide ? Smartphone : Monitor}
              disabled={!ready}
              accessibilityLabel={
                wide
                  ? t('artifacts.phone', 'Use phone layout')
                  : t('artifacts.desktop', 'Use desktop layout')
              }
              onPress={() => setWide(!wide)}
            />
            <NavBarButton
              icon={ExternalLink}
              accessibilityLabel={t('artifacts.browser', 'Open in browser')}
              onPress={open}
            />
          </>
        }
      />
      {state === 'failed' ? (
        <MobileStateView
          title={t('artifacts.previewError', 'Preview unavailable')}
          message={t(
            'artifacts.previewHint',
            'Check your connection or open the link in your browser.'
          )}
          action={{ label: t('artifacts.retry', 'Try again'), onPress: () => setState('loading') }}
          secondaryAction={{ label: t('artifacts.browser', 'Open in browser'), onPress: open }}
        />
      ) : (
        <View style={{ flex: 1 }}>
          <WebView
            ref={ref}
            source={{ uri }}
            cacheEnabled={false}
            incognito={Platform.OS === 'ios'}
            thirdPartyCookiesEnabled={false}
            domStorageEnabled={false}
            allowFileAccess={false}
            mixedContentMode="never"
            javaScriptCanOpenWindowsAutomatically={false}
            setBuiltInZoomControls
            setDisplayZoomControls={false}
            scalesPageToFit
            // A whitelist miss launches the OS handler before our navigation guard can refuse it.
            originWhitelist={['*']}
            onOpenWindow={() => undefined}
            onShouldStartLoadWithRequest={(request) =>
              request.isTopFrame === false || request.url.split('#')[0] === uri.split('#')[0]
            }
            // Once the page is in, more progress would only put off showing it.
            onLoadProgress={
              state === 'loading'
                ? ({ nativeEvent }) => setProgress(nativeEvent.progress)
                : undefined
            }
            onLoad={() => setState((current) => (current === 'loading' ? 'loaded' : current))}
            onMessage={() => {
              // On an old Android web view the artifact can send one too, before its width is known.
              if (wide !== null) {
                setState((current) => (current === 'loaded' ? 'ready' : current))
              }
            }}
            onError={() => setState('failed')}
            onHttpError={({ nativeEvent }) => {
              if (nativeEvent.url === uri) {
                setState('failed')
              }
            }}
            onContentProcessDidTerminate={() => setState('failed')}
            onRenderProcessGone={() => setState('failed')}
          />
          {uncovered ? null : (
            <MotionView
              ref={cover.ref}
              pointerEvents={ready ? 'none' : 'auto'}
              style={[StyleSheet.absoluteFill, { backgroundColor: colors.bgBase }, cover.style]}
            >
              <MobileStateView
                loading
                onRetry={null}
                title={t('artifacts.previewLoading', 'Opening artifact…')}
              />
            </MotionView>
          )}
        </View>
      )}
    </View>
  )
}
