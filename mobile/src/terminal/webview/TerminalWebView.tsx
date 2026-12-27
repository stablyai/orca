import { useRef, useCallback, useEffect, useState, forwardRef, useImperativeHandle } from 'react'
import { Platform, View } from 'react-native'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { TerminalWebViewHandle, TerminalWebViewProps } from './terminal-webview-contract'
import { TerminalWebViewEngineErrorOverlay } from './terminal-webview-engine-error-state'
import { TERMINAL_WEBVIEW_FRAME_STYLES } from './terminal-webview-frame-styles'
import { xtermWebViewSource } from '../document/native-terminal-html'
import { terminalBundledFontCss } from '../fonts/terminal-bundled-font-css'
import {
  DEFAULT_TERMINAL_FONT_STYLE,
  type TerminalFontId
} from '../preferences/terminal-font-style'
import type { TerminalWebViewCommand } from './terminal-webview-messages'
import { useTerminalWebViewController } from './use-terminal-webview-controller'

type Props = TerminalWebViewProps

const INLINE_WEBVIEW_ORIGIN_WHITELIST = ['about:blank', 'about:srcdoc']

function allowInlineDocumentNavigation(request: ShouldStartLoadRequest): boolean {
  return request.url === 'about:blank' || request.url === 'about:srcdoc'
}

export const TerminalWebView = forwardRef<TerminalWebViewHandle, Props>(
  function TerminalWebView(props, ref) {
    const t = useMobileTranslation()
    const selectionCopyLabel = t('common.copy', 'Copy')
    const selectionAllLabel = t('session.terminalSelection.selectAll', 'Select all')
    const webViewRef = useRef<WebView>(null)
    // Increment on retry so Android actually mounts a fresh WebView after onRenderProcessGone.
    const [mountKey, setMountKey] = useState(0)
    // Seed scale/style in page source before document startup; Android injected scripts may run too late.
    const [startFontStyle] = useState(() => props.fontStyle ?? DEFAULT_TERMINAL_FONT_STYLE)
    const [source] = useState(() =>
      xtermWebViewSource({
        textScale: props.textScale ?? 1,
        fontStyle: startFontStyle,
        shown: props.shownAtMount ?? true,
        webgl: Platform.OS !== 'android',
        selectionLabels: { copy: selectionCopyLabel, selectAll: selectionAllLabel }
      })
    )
    const appliedSelectionLabelsRef = useRef({
      copy: selectionCopyLabel,
      selectAll: selectionAllLabel
    })
    useEffect(() => {
      if (
        appliedSelectionLabelsRef.current.copy === selectionCopyLabel &&
        appliedSelectionLabelsRef.current.selectAll === selectionAllLabel
      ) {
        return
      }
      appliedSelectionLabelsRef.current = { copy: selectionCopyLabel, selectAll: selectionAllLabel }
      webViewRef.current?.injectJavaScript(
        `(()=>{var c=document.getElementById('sel-menu-copy');if(c)c.textContent=${JSON.stringify(selectionCopyLabel)};var a=document.getElementById('sel-menu-all');if(a)a.textContent=${JSON.stringify(selectionAllLabel)};})();true;`
      )
    }, [selectionCopyLabel, selectionAllLabel])
    // No asset server here: each bundled font travels once per document load on the first command that needs it.
    const fontsInDocumentRef = useRef<Set<TerminalFontId>>(new Set([startFontStyle.font]))

    const post = useCallback((command: TerminalWebViewCommand & { id: number }) => {
      const font =
        command.type === 'set-font-style' || command.type === 'init'
          ? command.fontStyle?.font
          : undefined
      const fontFaceCss =
        font && !fontsInDocumentRef.current.has(font) ? terminalBundledFontCss(font) : undefined
      if (font) {
        fontsInDocumentRef.current.add(font)
      }
      webViewRef.current?.postMessage(
        JSON.stringify(fontFaceCss ? { ...command, fontFaceCss } : command)
      )
    }, [])

    const {
      clearEngineError,
      engineError,
      handle,
      receive,
      reportNativeEngineError,
      resetReadiness
    } = useTerminalWebViewController(props, {
      post,
      // iOS can preserve the native view while discarding its JS/backing-store state.
      pingsOnForegroundRecovery: () => Platform.OS === 'ios'
    })

    useImperativeHandle(ref, () => handle, [handle])
    const handleLoadStart = useCallback(() => {
      fontsInDocumentRef.current = new Set([startFontStyle.font])
      resetReadiness()
    }, [resetReadiness, startFontStyle.font])

    const handleMessage = useCallback(
      (event: WebViewMessageEvent) => {
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(event.nativeEvent.data) as Record<string, unknown>
        } catch {
          return
        }
        receive(msg)
      },
      [receive]
    )

    const handleReload = useCallback(() => {
      resetReadiness()
      clearEngineError()
      fontsInDocumentRef.current = new Set([startFontStyle.font])
      if (Platform.OS === 'android') {
        setMountKey((key) => key + 1)
      } else {
        webViewRef.current?.reload()
      }
    }, [clearEngineError, resetReadiness, startFontStyle.font])

    const handleContentProcessDidTerminate = useCallback(() => {
      // Content-process recovery must discard dead-document commands and prove new readiness before replay.
      resetReadiness()
      clearEngineError()
      webViewRef.current?.reload()
    }, [clearEngineError, resetReadiness])

    return (
      <View style={[TERMINAL_WEBVIEW_FRAME_STYLES.container, props.style]}>
        <WebView
          key={mountKey}
          ref={webViewRef}
          source={source}
          style={TERMINAL_WEBVIEW_FRAME_STYLES.webview}
          originWhitelist={INLINE_WEBVIEW_ORIGIN_WHITELIST}
          onShouldStartLoadWithRequest={allowInlineDocumentNavigation}
          cacheEnabled={false}
          setSupportMultipleWindows={false}
          allowFileAccess={false}
          allowsLinkPreview={false}
          bounces={false}
          overScrollMode="never"
          javaScriptEnabled
          scrollEnabled={false}
          // Prevent Android parent gestures from intercepting drags before xterm sees them.
          nestedScrollEnabled
          scalesPageToFit={false}
          // Fix Android textZoom at 100 so OS font scaling cannot exceed xterm’s canvas-measured grid.
          textZoom={100}
          onLoadStart={handleLoadStart}
          onMessage={handleMessage}
          onError={(event) =>
            reportNativeEngineError(
              t('terminal.webView.loadFailed', 'Terminal WebView load failed'),
              event
            )
          }
          onHttpError={(event) =>
            reportNativeEngineError(
              t('terminal.webView.httpError', 'Terminal WebView HTTP error'),
              event
            )
          }
          onRenderProcessGone={(event) => {
            resetReadiness()
            reportNativeEngineError(
              t('terminal.webView.renderProcessEnded', 'Terminal WebView render process ended'),
              event
            )
          }}
          onContentProcessDidTerminate={handleContentProcessDidTerminate}
        />
        {engineError ? (
          <TerminalWebViewEngineErrorOverlay message={engineError} onReload={handleReload} />
        ) : null}
      </View>
    )
  }
)
