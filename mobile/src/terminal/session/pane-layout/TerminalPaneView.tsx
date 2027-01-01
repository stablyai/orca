import type { TerminalFontStyle } from '../../preferences/terminal-font-style'
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { AppState, StyleSheet, View, Pressable, type HostInstance } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { ParsedFileLinkLocation } from '#shared/file-links/file-link-location'
import { terminalPaneKeyboardLayout } from './mobile-terminal-pane-layout'
import { spacing, typography, pressedStyle } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import type { TerminalFrame, TerminalHostSettings } from '../../webview/terminal-webview-messages'
import { TerminalWebView } from '../../webview/TerminalWebView'
import { MobileSessionDockOverlapContext } from '../../../session/mobile-session-dock-overlap'
import { MobileNativeChatFloatingControls } from '../../../session/native-chat/lower-region/MobileNativeChatFloatingControls'
import { useDockKeysRide } from '../accessory-keys/dock-keys-motion'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import { useReadFirst } from '../../../components/bottom-drawer/ReadFirst'
import { MotionView } from '../../../components/motion/css-transition'
import { useKeyboardFollow, useKeyboardResize } from '../../../components/motion/keyboard-follow'
import type {
  TerminalFileTapFallback,
  TerminalFindResults,
  TerminalKeyboardAvoidanceMetrics,
  TerminalModes,
  TerminalPointerInput,
  TerminalWebViewHandle
} from '../../webview/terminal-webview-contract'
import type { RuntimeMobileTerminalTheme } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { terminalFrameStyle } from '../../webview/terminal-webview-frame-styles'
import { MobileSplitPaneHeadingContent } from '../../../session/tabs/MobileSplitPaneHeadingContent'
import type { TerminalResumeState } from '../streaming/terminal-stream-resume'
import { TerminalFirstOutput } from './TerminalFirstOutput'
import { forgetTerminalScreen, noteTerminalScreen } from '../../input-delivery/terminal-question'

const PANE_HEADING_HEIGHT = 44

type TerminalPaneViewProps = {
  handle: string
  /** What its agent waits for an answer to: a tap can click one. */
  asks: string | null
  active: boolean
  visible?: boolean
  splitIndex?: number
  splitDirection?: 'row' | 'column'
  splitFrame?: TerminalFrame
  keyboardInset?: number
  title?: string
  onFrame?: (handle: string, frame: TerminalFrame) => void
  keyboardLift: number
  terminalTheme?: RuntimeMobileTerminalTheme
  hostSettings?: TerminalHostSettings
  textScale: number
  fontStyle: TerminalFontStyle
  onRef: (handle: string, ref: TerminalWebViewHandle | null) => void
  // Must keep one identity: the pane reports its document gone when it unmounts.
  onDocumentReleased: (handle: string) => void
  // The pane is about to go, with its terminal still there to read.
  onLeave: (handle: string) => void
  onWebReady: (handle: string) => void
  onSelectionMode: (handle: string, active: boolean) => void
  onSelectionCopy: (handle: string, text: string) => void
  onSelectionEvicted: (handle: string) => void
  onClipboardWrite: (handle: string, text: string) => void
  onModesChanged: (handle: string, modes: TerminalModes) => void
  onKeyboardAvoidanceMetrics: (handle: string, metrics: TerminalKeyboardAvoidanceMetrics) => void
  onHaptic: (kind: 'selection' | 'success' | 'error' | 'edge-bump') => void
  onTerminalInput: (handle: string, bytes: string, input?: TerminalPointerInput) => void
  onTerminalQueryReply: (handle: string, bytes: string) => void
  onTerminalInteraction: (handle: string) => void
  onTerminalTap: (handle: string) => void
  onFileTap: (
    handle: string,
    candidates: readonly ParsedFileLinkLocation[],
    fallback?: TerminalFileTapFallback
  ) => void
  onOpenUrl: (handle: string, url: string) => void
  onTextScaleChange: (scale: number) => void
  onCellBoxChange: (handle: string) => void
  terminalResume: TerminalResumeState
  connected: boolean
  onRetry: (handle: string) => void
  onFindResults: (handle: string, results: TerminalFindResults) => void
}

export function TerminalPaneView({
  handle,
  asks,
  active,
  visible = active,
  splitIndex,
  splitDirection = 'row',
  splitFrame,
  keyboardInset = 0,
  title,
  onFrame,
  keyboardLift,
  terminalTheme,
  hostSettings,
  textScale,
  fontStyle,
  onRef,
  onDocumentReleased,
  onLeave,
  onWebReady,
  onSelectionMode,
  onSelectionCopy,
  onSelectionEvicted,
  onClipboardWrite,
  onModesChanged,
  onKeyboardAvoidanceMetrics,
  onHaptic,
  onTerminalInput,
  onTerminalQueryReply,
  onTerminalInteraction,
  onTerminalTap,
  onFileTap,
  onOpenUrl,
  onTextScaleChange,
  onCellBoxChange,
  terminalResume,
  connected,
  onRetry,
  onFindResults
}: TerminalPaneViewProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  useEffect(() => () => onDocumentReleased(handle), [handle, onDocumentReleased])
  useEffect(() => () => forgetTerminalScreen(handle), [handle])
  useLayoutEffect(() => () => onLeave(handle), [handle, onLeave])
  // A terminal that failed to load shows its own Retry there instead.
  const [failed, setFailed] = useState(false)
  // Rows from an earlier visit: dimmed, and no touch reaches them.
  const showsLastRows = useSyncExternalStore(
    terminalResume.subscribe,
    useCallback(() => terminalResume.showsLastRows(handle), [terminalResume, handle])
  )
  const covered = showsLastRows && !failed
  const [routeFocused, setRouteFocused] = useState(false)
  useFocusEffect(
    useCallback(() => {
      setRouteFocused(true)
      return () => setRouteFocused(false)
    }, [])
  )
  const [appActive, setAppActive] = useState(() => AppState.currentState === 'active')
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) =>
      setAppActive(state === 'active')
    )
    return () => subscription.remove()
  }, [])
  const viewportRef = useRef<HostInstance>(null)
  useReadFirst(viewportRef, asks)
  const webViewRef = useRef<TerminalWebViewHandle | null>(null)
  const setRef = useCallback(
    (ref: TerminalWebViewHandle | null) => {
      webViewRef.current = ref
      onRef(handle, ref)
    },
    [handle, onRef]
  )
  // Scrolled back through output: the chat's jump-to-latest button brings the newest lines back.
  const [scrolledUp, setScrolledUp] = useState(false)
  // Jumping must not take focus from the live field, or typing stops reaching the terminal.
  const keepsKeyboard = useKeyboardPersistingTaps('always')

  const [headingHeight, setHeadingHeight] = useState(PANE_HEADING_HEIGHT)
  const splitLayout =
    splitIndex !== undefined && splitFrame && splitFrame.height > 0
      ? terminalPaneKeyboardLayout(splitFrame, splitDirection, splitIndex, keyboardInset)
      : null
  // The text and the jump button ride the keyboard with the dock, and the dock's own keys as they slide.
  const keyboard = Math.max(0, keyboardInset - useContext(MobileSessionDockOverlapContext))
  const textFollow = useKeyboardFollow(keyboardLift, keyboard)
  const jumpFollow = useKeyboardFollow(splitLayout ? 0 : keyboardInset, keyboard)
  const resize = useKeyboardResize(keyboardInset, keyboard)
  const dockRide = useDockKeysRide()

  return (
    <MotionView
      // Hidden terminals the session keeps mounted preserve scrollback when the visible pair changes.
      pointerEvents={visible ? 'auto' : 'none'}
      style={[
        styles.terminalPane,
        splitIndex !== undefined &&
          (splitDirection === 'row'
            ? { width: '50%', left: splitIndex === 0 ? '0%' : '50%', right: undefined }
            : { height: '50%', top: splitIndex === 0 ? '0%' : '50%', bottom: undefined }),
        splitLayout && [
          { top: splitLayout.top, height: splitLayout.height, bottom: undefined },
          resize,
          dockRide('top', 'height')
        ],
        !visible && styles.terminalPaneHidden
      ]}
    >
      {splitIndex !== undefined && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            active
              ? t('session.terminalPaneView.focusedPane', '{{title}}, focused', {
                  title: title || t('session.terminalPaneView.terminal', 'Terminal')
                })
              : t('session.terminalPaneView.tapToFocusPane', '{{title}}, tap to focus', {
                  title: title || t('session.terminalPaneView.terminal', 'Terminal')
                })
          }
          accessibilityState={{ selected: active }}
          onPress={() => onTerminalTap(handle)}
          style={({ pressed }) => [
            styles.paneHeading,
            active && styles.paneHeadingActive,
            pressed && pressedStyle
          ]}
          onLayout={(event) => setHeadingHeight(event.nativeEvent.layout.height)}
        >
          <MobileSplitPaneHeadingContent
            handle={handle}
            fallbackTitle={title || t('session.terminalPaneView.terminal', 'Terminal')}
            titleStyle={[styles.paneTitle, active && styles.paneTitleActive]}
          />
        </Pressable>
      )}
      <View
        ref={viewportRef}
        style={[
          // The gutter is the terminal's own ground, so the text keeps off the screen edges.
          terminalFrameStyle(terminalTheme),
          styles.paneViewport
        ]}
      >
        <View
          // Unset, not 'auto': on the page 'auto' takes touches even inside a hidden terminal.
          pointerEvents={covered ? 'none' : undefined}
          style={[
            splitLayout
              ? { height: Math.max(0, splitLayout.originalHeight - headingHeight) }
              : styles.terminalWebView,
            // Outside the measured frame, so the columns fit the width the text actually has.
            styles.gutter
          ]}
          onLayout={(event) => onFrame?.(handle, event.nativeEvent.layout)}
        >
          <MotionView style={[styles.terminalWebView, textFollow, dockRide('transform')]}>
            <TerminalWebView
              ref={setRef}
              style={[styles.terminalWebView, covered && styles.lastRows]}
              terminalTheme={terminalTheme}
              hostSettings={hostSettings}
              textScale={textScale}
              fontStyle={fontStyle}
              shownAtMount={visible}
              interactionActive={visible && appActive && routeFocused && !showsLastRows}
              onEngineError={() => setFailed(true)}
              onWebReady={() => {
                setFailed(false)
                onWebReady(handle)
              }}
              onSelectionMode={(a) => onSelectionMode(handle, a)}
              onSelectionCopy={(t) => onSelectionCopy(handle, t)}
              onSelectionEvicted={() => onSelectionEvicted(handle)}
              onClipboardWrite={(t) => onClipboardWrite(handle, t)}
              onModesChanged={(m) => onModesChanged(handle, m)}
              onKeyboardAvoidanceMetrics={(m) => onKeyboardAvoidanceMetrics(handle, m)}
              onHaptic={onHaptic}
              onTerminalInput={(bytes, input) => onTerminalInput(handle, bytes, input)}
              onTerminalQueryReply={(bytes) => onTerminalQueryReply(handle, bytes)}
              onTerminalInteraction={() => onTerminalInteraction(handle)}
              onTerminalTap={() => onTerminalTap(handle)}
              onFileTap={(candidates, fallback) => onFileTap(handle, candidates, fallback)}
              onOpenUrl={(url) => onOpenUrl(handle, url)}
              onTextScaleChange={onTextScaleChange}
              onCellBoxChange={() => onCellBoxChange(handle)}
              onFindResults={(results) => onFindResults(handle, results)}
              onScrolledUpChange={setScrolledUp}
              onQuestion={(asks, readable) => noteTerminalScreen(handle, asks, readable)}
            />
          </MotionView>
        </View>
        <TerminalFirstOutput
          handle={handle}
          terminalResume={terminalResume}
          shown={visible && connected}
          onRetry={onRetry}
        />
        {/* A split pane already ends above the keyboard; a full pane sits under the lifted dock. */}
        <MotionView
          ref={keepsKeyboard}
          pointerEvents="box-none"
          style={[StyleSheet.absoluteFill, jumpFollow, dockRide('transform')]}
        >
          <MobileNativeChatFloatingControls
            staysOver
            showJumpToTail={visible && scrolledUp}
            onJumpToTail={() => webViewRef.current?.scrollToBottom()}
          />
        </MotionView>
      </View>
    </MotionView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  terminalPane: {
    ...StyleSheet.absoluteFill
  },
  paneViewport: { overflow: 'hidden' },
  // A full touch target: tapping a heading is how the other pane takes the keys.
  paneHeading: {
    minHeight: PANE_HEADING_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.bgPanel,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  paneHeadingActive: { borderBottomColor: colors.textPrimary },
  paneTitle: { flexShrink: 1, color: colors.textSecondary, fontSize: typography.bodySize },
  paneTitleActive: { color: colors.textPrimary, fontWeight: '600' },
  terminalPaneHidden: {
    opacity: 0
  },
  terminalWebView: {
    flex: 1
  },
  lastRows: { opacity: 0.6 },
  gutter: {
    marginHorizontal: spacing.sm
  }
}))
