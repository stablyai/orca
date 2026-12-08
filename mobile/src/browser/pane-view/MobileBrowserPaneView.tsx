import {
  memo,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction
} from 'react'
import { Image, View as FrameView, type ImageStyle, type ViewStyle } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../../platform/keyboard/keyboard-persisting-taps'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { Banner } from '../../ui/components/Banner'
import { Button } from '../../ui/components/Button'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { TextInput, View } from '../../ui/primitives'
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
  controlsDisabled: boolean
  dialog: BrowserDialogState | null
  pagePrompt: MobileBrowserPagePromptState | null
  answerPagePrompt: (value: unknown) => Promise<void>
  error: string | null
  frameGeometry: BrowserFrameGeometry | null
  frameLayers: readonly [BrowserFrameLayerBinding, BrowserFrameLayerBinding]
  goBack: () => void
  goForward: () => void
  keyboardLift: number
  layoutRef: RefObject<BrowserTouchLayout | null>
  navigateToAddress: () => Promise<void>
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
// Area budget prevents starvation: C6.6 with budget disabled measured 299 dropped/6 applied and a persistent spinner.
export function MobileBrowserPaneView(props: MobileBrowserPaneViewProps) {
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
    controlsDisabled,
    dialog,
    pagePrompt,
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
  const typing = useMobileBrowserLiveTyping({ disabled: controlsDisabled, pageInput })
  // While typing, a tap on the page (the next field, say) keeps the keyboard up.
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const loadFailure = useMobileBrowserLoadFailure({
    loadError: tab.loadError,
    certificateFailure: tab.certificateFailure,
    browserPageId: tab.browserPageId,
    certificateTrustSupported,
    onProceedCertificate: proceedCertificate
  })
  const menuGroups = useMobileBrowserPageMenu({
    url: tab.url,
    canGoForward: tab.canGoForward,
    controlsDisabled,
    browserViewMode,
    selectBrowserViewMode,
    goForward,
    proceedUnsafe: loadFailure?.proceedUnsafe ?? null,
    onToast
  })
  return (
    <View className="min-h-0 flex-1 bg-background">
      <View
        ref={typing.focused ? keepsKeyboard : undefined}
        className="min-h-0 flex-1 overflow-hidden bg-background"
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
                className="items-center justify-center"
                style={{
                  width: frameGeometry.renderedWidth,
                  height: frameGeometry.renderedHeight,
                  transform: [{ translateX: zoom.offsetX }, { translateY: zoom.offsetY }]
                }}
              >
                <View
                  className="items-center justify-center overflow-hidden"
                  style={{
                    width: frameGeometry.renderedWidth,
                    height: frameGeometry.renderedHeight,
                    transform: [{ scale: zoom.scale }]
                  }}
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
        {loadFailure ? (
          <MobileBrowserLoadFailure
            failure={loadFailure}
            retryDisabled={controlsDisabled}
            onRetry={retryFailedLoad}
            // The sign-in sheet has no ⋯, so its way past a certificate warning stays beside Retry.
            showProceedUnsafe={bare}
          />
        ) : null}
        {!renderedFrameSource || busy || error || streamStopped ? (
          // Only the spinner or the reason; no scrim, which read as a grey wash over a light page.
          <View
            pointerEvents={streamStopped ? 'box-none' : 'none'}
            className="absolute inset-0 items-center justify-center gap-2 p-8"
          >
            {/* Key busy indicator on received pixels, not ready status: ready streams may send no frames. */}
            {busy || (!renderedFrameSource && !error && !streamStopped) ? <Spinner /> : null}
            {streamStopped ? (
              // One line like desktop's stream toast (Paper's Toast): the reason, then Reconnect.
              <View className="max-w-full flex-row items-center gap-3 rounded-lg bg-popover py-1.5 pr-1 pl-4 shadow-menu">
                <Text variant="subhead" className="shrink">
                  {streamStopped}
                </Text>
                <Button
                  label={t('browser.paneView.reconnect', 'Reconnect')}
                  variant="tertiary"
                  size="sm"
                  onPress={reconnectStream}
                />
              </View>
            ) : error ? (
              <Banner tone="danger" title={error} className="self-stretch" />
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
        navigateToAddress={() => void navigateToAddress()}
        showStop={showStop}
        stopPage={stopPage}
        reloadPage={reloadPage}
        goBack={goBack}
        onKeyboard={typing.focus}
        menuGroups={menuGroups}
      />
      {/* The hidden field the keyboard types into, at a size the page never zooms to. */}
      <TextInput
        {...typing.inputProps}
        className="absolute bottom-0 left-0 size-px text-body opacity-0"
        accessibilityLabel={t('browser.bottomBar.typeOnPage', 'Type on page')}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        caretHidden
        blurOnSubmit={false}
        editable={!controlsDisabled}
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
  const sized = width !== undefined && height !== undefined
  return (
    <>
      {/* The page canvas: plain views, since the frame pacer sets their opacity natively. */}
      {([0, 1] as const).map((layer) => (
        <FrameView
          key={layer}
          ref={frameLayers[layer].attachView}
          pointerEvents="none"
          style={layer === 0 ? FRAME_LAYER : FRAME_LAYER_HIDDEN}
        >
          <Image
            ref={frameLayers[layer].attachImage}
            source={renderedFrameSource}
            resizeMode={sized ? 'stretch' : 'contain'}
            fadeDuration={0}
            onLoad={frameLayers[layer].onLoad}
            onError={frameLayers[layer].onError}
            style={sized ? { width, height } : FRAME_FILL}
          />
        </FrameView>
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

const FRAME_LAYER: ViewStyle = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  alignItems: 'center',
  justifyContent: 'center'
}
const FRAME_LAYER_HIDDEN: ViewStyle = { ...FRAME_LAYER, opacity: 0 }
const FRAME_FILL: ImageStyle = { width: '100%', height: '100%' }
