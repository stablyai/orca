import {
  memo,
  useEffect,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction
} from 'react'
import { ActivityIndicator, Image, Text, TextInput, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { currentSoftKeyboardHeight } from '../../platform/keyboard/keyboard-occlusion'
import { useKeyboardPersistingTaps } from '../../platform/keyboard/keyboard-persisting-taps'
import { reopensFocusedInputWhenKeyboardHidden } from '../../terminal/keyboard/terminal-live-input-keyboard-reopen'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { MobileStateButton } from '../../components/feedback/MobileStateView'
import { ArrivalFade } from '../../components/motion/ArrivalFade'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { useShownAfter } from '../../components/motion/use-shown-after'
import { MobileHtmlPreview } from '../../files/preview/documents/MobileHtmlPreview'
import type { PhoneHtmlPage } from '../phone-html/use-phone-html-page'
import { MobileBrowserBottomBar } from './MobileBrowserBottomBar'
import { useNewBrowserTabAddressFocus } from './new-browser-tab-address-focus'
import { MobileBrowserJavaScriptDialog } from './MobileBrowserJavaScriptDialog'
import { MobileBrowserPagePrompt } from './MobileBrowserPagePrompt'
import type { MobileBrowserPagePromptState } from '../page-interaction/use-mobile-browser-page-prompts'
import { MobileBrowserPageKeys } from './MobileBrowserPageKeys'
import { MobileBrowserLoadFailure, useMobileBrowserLoadFailure } from './MobileBrowserLoadFailure'
import { useMobileBrowserPageMenu } from './use-mobile-browser-page-menu'
import { useMobileBrowserLiveTyping } from '../page-interaction/use-mobile-browser-live-typing'
import type { MobileBrowserPageInput } from '../page-interaction/use-mobile-browser-page-input-queue'
import { mobileBrowserPaneStylesSheet as stylesSheet } from './mobile-browser-pane-styles'
import type { BrowserFrameLayerBinding } from '../screencast/browser-frame-pacer'
import type {
  BrowserFrameGeometry,
  BrowserTouchLayout,
  BrowserZoomState
} from '../page-interaction/browser-touch-geometry'
import type { MobileBrowserViewMode } from '../screencast/browser-screencast-request-parameters'
import type { MobileBrowserTab } from '../../session/tabs/mobile-session-tabs'
import type { BrowserDialogState } from '../screencast/mobile-browser-stream-events'
import type { MobileCertificateProceedFailure } from '../certificate/mobile-browser-certificate-proceed'
import { useThemedStyles } from '../../theme/themed-styles'

type MobileBrowserPaneViewProps = {
  /** Just the page and typing, for a sign-in: no address, page buttons or ⋯. */
  bare?: boolean
  /** Drawn over the page's foot, e.g. a sheet's own toast where the screen's would sit under it. */
  pageOverlay?: ReactNode
  addressFocused: boolean
  addressValue: string
  bottomInset: number
  browserViewMode: MobileBrowserViewMode
  busy: boolean
  certificateTrustSupported: boolean
  connected: boolean
  controlsDisabled: boolean
  dialog: BrowserDialogState | null
  pagePrompt: MobileBrowserPagePromptState | null
  /** The tab's workspace HTML file, when the phone can draw it. */
  phonePage: PhoneHtmlPage | null
  answerPagePrompt: (value: unknown) => Promise<void>
  error: string | null
  frameGeometry: BrowserFrameGeometry | null
  frameLayers: readonly [BrowserFrameLayerBinding, BrowserFrameLayerBinding]
  goBack: () => void
  goForward: () => void
  keyboardLift: number
  layoutRef: RefObject<BrowserTouchLayout | null>
  navigateToAddress: (address: string) => void
  proceedCertificate: (challengeId: string) => Promise<MobileCertificateProceedFailure | null>
  reconnectStream: () => void
  reloadPage: () => void
  retryFailedLoad: () => void
  renderedFrameSource: { uri: string } | null
  selectBrowserViewMode: (mode: MobileBrowserViewMode) => void
  sendDialogCommand: (
    method: 'browser.dialogDismiss' | 'browser.dialogAccept',
    promptText?: string
  ) => Promise<void>
  pageInput: MobileBrowserPageInput
  onToast: (message: string, durationMs?: number) => void
  setAddressFocused: Dispatch<SetStateAction<boolean>>
  setAddressValue: Dispatch<SetStateAction<string>>
  setLayout: Dispatch<SetStateAction<BrowserTouchLayout | null>>
  setViewportSurfaceNode: (node: HTMLDivElement | null) => void
  showStop: boolean
  stopPage: () => void
  /** Why the host stopped the stream; the frame on screen is the last one it sent. */
  streamStopped: string | null
  tab: MobileBrowserTab
  zoom: BrowserZoomState
}

// Frame cap can leave viewport unpainted despite live stream; oversized frames are dropped, never fatal.
// Area budget prevents starvation: a run with the budget disabled measured 299 dropped/6 applied and a persistent spinner.
export function MobileBrowserPaneView(props: MobileBrowserPaneViewProps) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const {
    bare = false,
    pageOverlay,
    addressFocused,
    addressValue,
    bottomInset,
    browserViewMode,
    busy,
    certificateTrustSupported,
    connected,
    controlsDisabled,
    dialog,
    pagePrompt,
    phonePage,
    answerPagePrompt,
    error,
    frameGeometry,
    frameLayers,
    goBack,
    goForward,
    keyboardLift,
    layoutRef,
    navigateToAddress,
    proceedCertificate,
    reconnectStream,
    reloadPage,
    retryFailedLoad,
    renderedFrameSource,
    selectBrowserViewMode,
    sendDialogCommand,
    pageInput,
    onToast,
    setAddressFocused,
    setAddressValue,
    setLayout,
    setViewportSurfaceNode,
    showStop,
    stopPage,
    streamStopped,
    tab,
    zoom
  } = props
  const hostPlatform = useOptionalHostProtocolGates()?.hostPlatform
  // Only the blank tab + just made takes the keyboard; coming back to a blank tab later doesn't.
  const addressFocus = useNewBrowserTabAddressFocus(tab.browserPageId)
  const phoneDrawn = phonePage?.drawn === true
  const typing = useMobileBrowserLiveTyping({
    disabled: controlsDisabled || phoneDrawn,
    getKeyboardHeight: currentSoftKeyboardHeight,
    reopenFocusedInputWhenKeyboardHidden: reopensFocusedInputWhenKeyboardHidden(),
    pageInput
  })
  const { blur: stopTyping } = typing
  useEffect(() => {
    // The keyboard would go on typing into the page on the computer, now out of sight.
    if (phoneDrawn) {
      stopTyping()
    }
  }, [phoneDrawn, stopTyping])
  // While typing, a tap on the page (the next field, say) keeps the keyboard up.
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const loadFailure = useMobileBrowserLoadFailure({
    loadError: tab.loadError,
    certificateFailure: tab.certificateFailure,
    browserPageId: tab.browserPageId,
    certificateTrustSupported,
    onProceedCertificate: proceedCertificate
  })
  // Keyed on received pixels, not ready status: ready streams may send no frames, and a page kept
  // from the last visit needs no spinner over it.
  const spinning = useShownAfter(
    connected &&
      (phoneDrawn
        ? phonePage.html === null
        : busy || (!renderedFrameSource && !error && !streamStopped)),
    MOTION_ROLES.contentSwap.spinnerDelayMs
  )
  const menuGroups = useMobileBrowserPageMenu({
    url: tab.url,
    canGoForward: tab.canGoForward,
    controlsDisabled,
    browserViewMode,
    selectBrowserViewMode,
    phonePage,
    goForward,
    proceedUnsafe: loadFailure?.proceedUnsafe ?? null,
    onToast
  })
  return (
    <View style={styles.root}>
      <View
        ref={typing.focused ? keepsKeyboard : undefined}
        style={styles.viewport}
        onLayout={(event) => {
          const next = {
            width: event.nativeEvent.layout.width,
            height: event.nativeEvent.layout.height
          }
          const current = layoutRef.current
          if (current && current.width === next.width && current.height === next.height) {
            return
          }
          layoutRef.current = next
          setLayout(next)
        }}
      >
        {/* DOM surface beneath overlays: pointer capture and touch-action: none stop iPadOS WKWebView from hijacking drags. */}
        <div ref={setViewportSurfaceNode} style={PAGE_SURFACE_STYLE}>
          {renderedFrameSource ? (
            frameGeometry ? (
              <View
                pointerEvents="none"
                style={[
                  styles.browserZoomOffset,
                  {
                    width: frameGeometry.renderedWidth,
                    height: frameGeometry.renderedHeight,
                    transform: [{ translateX: zoom.offsetX }, { translateY: zoom.offsetY }]
                  }
                ]}
              >
                <View
                  style={[
                    styles.browserFrameBox,
                    {
                      width: frameGeometry.renderedWidth,
                      height: frameGeometry.renderedHeight,
                      transform: [{ scale: zoom.scale }]
                    }
                  ]}
                >
                  <MobileBrowserFrameLayers
                    frameLayers={frameLayers}
                    renderedFrameSource={renderedFrameSource}
                    width={frameGeometry.renderedWidth}
                    height={frameGeometry.renderedHeight}
                  />
                </View>
              </View>
            ) : (
              <MobileBrowserFrameLayers
                frameLayers={frameLayers}
                renderedFrameSource={renderedFrameSource}
              />
            )
          ) : null}
        </div>
        {phoneDrawn ? (
          // Opaque before the file arrives too, so no touch reaches the page on the computer.
          <View style={styles.phonePage}>
            {phonePage.html === null ? null : (
              <MobileHtmlPreview html={phonePage.html} mode="preview" renderSource={() => null} />
            )}
          </View>
        ) : null}
        {loadFailure ? (
          <MobileBrowserLoadFailure
            failure={loadFailure}
            retryDisabled={controlsDisabled}
            onRetry={retryFailedLoad}
            // The sign-in sheet has no ⋯, so its way past a certificate warning stays beside Retry.
            showProceedUnsafe={bare}
          />
        ) : null}
        {spinning || error || streamStopped ? (
          <View pointerEvents={streamStopped ? 'box-none' : 'none'} style={styles.overlay}>
            {spinning ? (
              <ArrivalFade animate>
                <ActivityIndicator size="small" color={colors.textSecondary} />
              </ArrivalFade>
            ) : null}
            {streamStopped ? (
              <View style={styles.streamStopped}>
                <Text style={styles.streamStoppedText}>{streamStopped}</Text>
                <MobileStateButton
                  inRow
                  label={t('browser.paneView.reconnect', 'Reconnect')}
                  onPress={reconnectStream}
                />
              </View>
            ) : error ? (
              <Text style={styles.errorText}>{error}</Text>
            ) : null}
          </View>
        ) : null}
        {pageOverlay}
      </View>

      <MobileBrowserBottomBar
        bare={bare}
        url={tab.url}
        canGoBack={tab.canGoBack}
        loading={tab.loading}
        loadFailed={tab.loadError != null}
        bottomInset={bottomInset}
        keyboardLift={keyboardLift}
        controlsDisabled={controlsDisabled}
        addressValue={addressValue}
        addressFocused={addressFocused}
        setAddressValue={setAddressValue}
        setAddressFocused={(focused) => {
          setAddressFocused(focused)
          if (focused) {
            addressFocus.done()
          }
        }}
        focusWhenReady={addressFocus.pending}
        navigateToAddress={navigateToAddress}
        showStop={showStop}
        stopPage={stopPage}
        reloadPage={reloadPage}
        goBack={goBack}
        onKeyboard={typing.focus}
        onShowLivePage={phoneDrawn ? () => phonePage.setLive(true) : null}
        menuGroups={menuGroups}
      />
      <TextInput
        {...typing.inputProps}
        style={styles.liveInput}
        accessibilityLabel={t('browser.bottomBar.typeOnPage', 'Type on page')}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        caretHidden
        blurOnSubmit={false}
        editable={!controlsDisabled && !phoneDrawn}
      />
      {typing.focused ? (
        <MobileBrowserPageKeys
          bottomInset={bottomInset}
          keyboardLift={keyboardLift}
          hostPlatform={hostPlatform}
          onKey={typing.pressKey}
          onDone={typing.blur}
        />
      ) : null}
      <MobileBrowserJavaScriptDialog dialog={dialog} sendDialogCommand={sendDialogCommand} />
      <MobileBrowserPagePrompt prompt={dialog ? null : pagePrompt} answer={answerPagePrompt} />
    </View>
  )
}

// Memoized so toolbar, address bar, loading, and zoom transforms never re-diff the dual Image layers.
const MobileBrowserFrameLayers = memo(function MobileBrowserFrameLayers({
  frameLayers,
  renderedFrameSource,
  width,
  height
}: {
  frameLayers: readonly [BrowserFrameLayerBinding, BrowserFrameLayerBinding]
  renderedFrameSource: { uri: string }
  width?: number
  height?: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const sized = width !== undefined && height !== undefined
  return (
    <>
      {([0, 1] as const).map((layer) => (
        <View
          key={layer}
          ref={frameLayers[layer].attachView}
          pointerEvents="none"
          style={
            layer === 0
              ? styles.browserImageLayer
              : [styles.browserImageLayer, styles.browserImageLayerHidden]
          }
        >
          <Image
            ref={frameLayers[layer].attachImage}
            source={renderedFrameSource}
            resizeMode={sized ? 'stretch' : 'contain'}
            fadeDuration={0}
            onLoad={frameLayers[layer].onLoad}
            onError={frameLayers[layer].onError}
            style={sized ? [styles.browserImage, { width, height }] : styles.browserImageFill}
          />
        </View>
      ))}
    </>
  )
})

const PAGE_SURFACE_STYLE: CSSProperties = {
  position: 'absolute',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  overflow: 'hidden',
  touchAction: 'none',
  userSelect: 'none',
  WebkitUserSelect: 'none',
  WebkitTouchCallout: 'none'
}
