import { ChevronLeft, ExternalLink, Monitor, Smartphone } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Alert, Platform, StyleSheet, View } from 'react-native'
import { WebView } from 'react-native-webview'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { openExternalLink } from '../platform/external-links/external-link'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { MobileArtifact } from './artifact-list'

// Resize the live document so switching layouts keeps form values and interactive charts.
function viewportScript(wide: boolean) {
  const viewport = wide ? 'width=1280' : 'width=device-width, initial-scale=1'
  return `(function(){
    const tag = document.querySelector('meta[name="viewport"]');
    if (!tag || !document.querySelector('iframe')) return;
    tag.content = '${viewport}, maximum-scale=5, user-scalable=yes';
  })();true;`
}

/** False on the page, whose rows leave for the browser. */
export const ARTIFACTS_OPEN_HERE = true

/** Opens a tapped artifact over the list; `viewer` is what to draw there. */
export function useArtifactViewer() {
  const [item, open] = useState<MobileArtifact | null>(null)
  const close = () => open(null)
  return { open, close, viewer: item ? <ArtifactViewer item={item} onBack={close} /> : null }
}

function ArtifactViewer({ item, onBack }: { item: MobileArtifact; onBack: () => void }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const ref = useRef<WebView>(null)
  // The cross-origin frame hides its content width. Give dashboards a desktop viewport first.
  const [wide, setWide] = useState(item.artifact.sourceContentType === 'text/html')
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const preview = new URL(item.shareUrl)
  preview.searchParams.set('embed', '1')
  const uri = preview.toString()
  useEffect(() => {
    if (state !== 'loading') {
      return
    }
    const timer = setTimeout(() => setState('failed'), 20000)
    return () => clearTimeout(timer)
  }, [state])
  const open = async () => {
    if (!(await openExternalLink(item.shareUrl))) {
      Alert.alert(t('artifacts.openError', 'Couldn’t open the link'))
    }
  }
  return (
    <>
      <NavBar
        title={item.title}
        subtitle={preview.hostname}
        leading={
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('artifacts.back', 'Back to artifacts')}
            onPress={onBack}
          />
        }
        trailing={
          <>
            <NavBarButton
              icon={wide ? Smartphone : Monitor}
              disabled={state !== 'ready'}
              accessibilityLabel={
                wide
                  ? t('artifacts.phone', 'Use phone layout')
                  : t('artifacts.desktop', 'Use desktop layout')
              }
              onPress={() => {
                ref.current?.injectJavaScript(viewportScript(!wide))
                setWide(!wide)
              }}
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
            onLoad={() => {
              ref.current?.injectJavaScript(viewportScript(wide))
              setState((current) => (current === 'failed' ? current : 'ready'))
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
          {state === 'loading' ? (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.bgBase }]}>
              <MobileStateView
                loading
                onRetry={null}
                title={t('artifacts.previewLoading', 'Opening artifact…')}
              />
            </View>
          ) : null}
        </View>
      )}
    </>
  )
}
