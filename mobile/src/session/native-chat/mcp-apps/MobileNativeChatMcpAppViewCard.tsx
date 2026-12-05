import { memo, useCallback, useContext, useMemo, useState } from 'react'
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { Maximize2, X } from 'lucide-react-native'
import {
  McpAppHostError,
  type McpAppDisplayMode
} from '../../../../../src/shared/mcp-apps/mcp-app-protocol'
import type { NativeChatMcpApp } from '../../../../../src/shared/mcp-apps/mcp-app-tool-ui'
import type { McpAppHostHandlers } from '../../../../../src/shared/mcp-apps/mcp-app-view-actions'
import type { AgentSessionMcpAppView } from '../../../../../src/shared/mcp-apps/mcp-app-view-record'
import { MarkdownLinkHandlerContext } from '../../../components/markdown/links/markdown-link-handler'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useWindowSafeAreaInsets } from '../../../layout/side-safe-area'
import { pressedStyle, radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { setMobileNativeChatDraftText } from '../composer/drafts/mobile-native-chat-draft-store'
import { mobileNativeChatMcpAppViewNeedsNetwork } from './mobile-native-chat-mcp-app-view-exchange'
import {
  callMobileNativeChatMcpAppViewTool,
  readMobileNativeChatMcpAppViewResource
} from './mobile-native-chat-mcp-app-view-read'
import type { MobileNativeChatMcpAppViewSource } from './mobile-native-chat-mcp-app-view-source'
import {
  mobileNativeChatMcpAppViewCallFailureText,
  mobileNativeChatMcpAppViewFailureText
} from './mobile-native-chat-mcp-app-view-text'
import { MobileNativeChatMcpAppViewFrame } from './MobileNativeChatMcpAppViewFrame'
import { useMobileNativeChatMcpAppView } from './use-mobile-native-chat-mcp-app-view'
import { useMobileNativeChatMcpAppViewFrameGrant } from './use-mobile-native-chat-mcp-app-view-frame-grant'

const RESERVED_HEIGHT = 240

/** What a card answers for its view on a phone. */
function useCardHandlers(
  source: MobileNativeChatMcpAppViewSource,
  callId: string,
  onCallOutcome: (failure: string | null) => void,
  onDisplayMode: (mode: McpAppDisplayMode) => McpAppDisplayMode
): McpAppHostHandlers {
  const openLink = useContext(MarkdownLinkHandlerContext)
  return useMemo<McpAppHostHandlers>(
    () => ({
      callTool: async (name, args) => {
        const reply = await callMobileNativeChatMcpAppViewTool(source, callId, name, args)
        if (reply.ok) {
          onCallOutcome(null)
          return reply.result
        }
        onCallOutcome(reply.error)
        throw new McpAppHostError(
          reply.message || mobileNativeChatMcpAppViewCallFailureText(reply.error)
        )
      },
      readResource: async (uri) => {
        const reply = await readMobileNativeChatMcpAppViewResource(source, callId, uri)
        if (reply.ok) {
          return { contents: reply.contents }
        }
        throw new McpAppHostError(
          reply.message || mobileNativeChatMcpAppViewCallFailureText(reply.error)
        )
      },
      message: (text) => {
        const { draftKey } = source
        if (!draftKey) {
          return false
        }
        // Unsent: the person reads what a view wrote before it goes to the agent.
        setMobileNativeChatDraftText(draftKey, (draft) =>
          draft.trim() ? `${draft.trimEnd()}\n${text}` : text
        )
        return true
      },
      openLink: (url) => {
        openLink(url)
        return true
      },
      requestDisplayMode: onDisplayMode
    }),
    [callId, onCallOutcome, onDisplayMode, openLink, source]
  )
}

/** One tool call's MCP App view on a phone: its frame under the run's header, and a full-screen sheet. */
export const MobileNativeChatMcpAppViewCard = memo(function MobileNativeChatMcpAppViewCard({
  source,
  callId,
  app,
  ended
}: {
  source: MobileNativeChatMcpAppViewSource
  callId: string
  app: NativeChatMcpApp
  /** The tool call is over, so its result is in the host's record (or will never be). */
  ended: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const granted = useMobileNativeChatMcpAppViewFrameGrant()
  const { state, retry } = useMobileNativeChatMcpAppView(source, callId, ended)
  const [height, setHeight] = useState(RESERVED_HEIGHT)
  const [fullscreen, setFullscreen] = useState(false)
  const [callFailure, setCallFailure] = useState<string | null>(null)
  // The card's view stays inline; a request for full screen opens the sheet beside it.
  const showInline = useCallback((mode: McpAppDisplayMode): McpAppDisplayMode => {
    setFullscreen(mode === 'fullscreen')
    return 'inline'
  }, [])
  const handlers = useCardHandlers(source, callId, setCallFailure, showInline)
  const view = state.kind === 'ready' ? state.view : null
  const title = view?.toolDefinition?.title ?? app.tool
  const header = (
    <Text style={styles.header} numberOfLines={1}>
      {title} · {app.server}
    </Text>
  )

  if (!granted) {
    return (
      <View style={styles.card}>
        {header}
        <Text style={styles.notice}>
          {t(
            'chat.nativeChatMcpApp.updateApp',
            'Update the Orca app on this phone to see this view.'
          )}
        </Text>
      </View>
    )
  }
  if (state.kind === 'failed') {
    return (
      <Pressable
        onPress={retry}
        accessibilityRole="button"
        accessibilityHint={t('chat.nativeChatMcpApp.retryHint', 'Tries to load it again')}
        style={({ pressed }) => [styles.card, pressed && pressedStyle]}
      >
        {header}
        <Text style={styles.notice}>{mobileNativeChatMcpAppViewFailureText(state.error, t)}</Text>
      </Pressable>
    )
  }
  if (!view) {
    return (
      <View style={styles.card}>
        {header}
        <View style={[styles.frame, styles.placeholder, { height }]}>
          <ActivityIndicator size="small" color={colors.textMuted} />
        </View>
      </View>
    )
  }
  if (mobileNativeChatMcpAppViewNeedsNetwork(view)) {
    return (
      <View style={styles.card}>
        {header}
        <Text style={styles.notice}>
          {t(
            'chat.nativeChatMcpApp.needsNetwork',
            'This view loads content from the network, which the phone app does not allow. Open the chat on a computer to see it.'
          )}
        </Text>
      </View>
    )
  }
  return (
    <View style={styles.card}>
      {header}
      <View style={[styles.frame, { height }]}>
        <MobileNativeChatMcpAppViewFrame
          view={view}
          settled={state.kind === 'ready' && state.settled}
          title={title}
          displayMode="inline"
          handlers={handlers}
          onInlineHeight={setHeight}
        />
        <Pressable
          onPress={() => setFullscreen(true)}
          accessibilityRole="button"
          accessibilityLabel={t(
            'chat.nativeChatMcpApp.openFullscreen',
            'Open {{title}} full screen',
            { title }
          )}
          hitSlop={8}
          style={({ pressed }) => [styles.openButton, pressed && pressedStyle]}
        >
          <Maximize2 size={14} color={colors.textSecondary} strokeWidth={2.2} />
        </Pressable>
      </View>
      {callFailure ? (
        <Text style={styles.notice}>
          {mobileNativeChatMcpAppViewCallFailureText(callFailure, t)}
        </Text>
      ) : null}
      {fullscreen ? (
        <MobileNativeChatMcpAppViewSheet
          source={source}
          callId={callId}
          view={view}
          settled={state.kind === 'ready' && state.settled}
          title={title}
          onClose={() => setFullscreen(false)}
        />
      ) : null}
    </View>
  )
})

/** The view again, filling the screen: a second document, as a phone's visuals open full screen. */
function MobileNativeChatMcpAppViewSheet({
  source,
  callId,
  view,
  settled,
  title,
  onClose
}: {
  source: MobileNativeChatMcpAppViewSource
  callId: string
  view: AgentSessionMcpAppView
  settled: boolean
  title: string
  onClose: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  const [callFailure, setCallFailure] = useState<string | null>(null)
  const showFullscreen = useCallback(
    (mode: McpAppDisplayMode): McpAppDisplayMode => {
      if (mode !== 'fullscreen') {
        onClose()
      }
      return 'fullscreen'
    },
    [onClose]
  )
  const handlers = useCardHandlers(source, callId, setCallFailure, showFullscreen)
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View
        style={[
          styles.sheet,
          {
            paddingTop: insets.top,
            paddingRight: insets.right,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left
          }
        ]}
      >
        <View style={styles.sheetHeader}>
          <Text style={styles.sheetTitle} numberOfLines={1}>
            {title}
          </Text>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={t('common.close', 'Close')}
            hitSlop={8}
            style={({ pressed }) => [styles.closeButton, pressed && pressedStyle]}
          >
            <X size={18} color={colors.textSecondary} strokeWidth={2.2} />
          </Pressable>
        </View>
        <View style={styles.sheetFrame}>
          <MobileNativeChatMcpAppViewFrame
            view={view}
            settled={settled}
            title={title}
            displayMode="fullscreen"
            handlers={handlers}
          />
        </View>
        {callFailure ? (
          <Text style={[styles.notice, styles.sheetNotice]}>
            {mobileNativeChatMcpAppViewCallFailureText(callFailure, t)}
          </Text>
        ) : null}
      </View>
    </Modal>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: { marginTop: spacing.xs, marginBottom: spacing.sm },
  header: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    marginBottom: spacing.xs
  },
  frame: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.surface,
    overflow: 'hidden'
  },
  placeholder: { alignItems: 'center', justifyContent: 'center' },
  notice: { color: colors.textMuted, fontSize: typography.metaSize, paddingVertical: spacing.xs },
  openButton: {
    position: 'absolute',
    top: spacing.xs,
    right: spacing.xs,
    width: 28,
    height: 28,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.chatPanel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  sheet: { flex: 1, backgroundColor: colors.bgBase },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  sheetTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '600'
  },
  closeButton: { padding: spacing.xs },
  sheetFrame: { flex: 1 },
  sheetNotice: { paddingHorizontal: spacing.md }
}))
