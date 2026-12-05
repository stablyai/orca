import { memo, useCallback, useContext, useMemo, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { Maximize2 } from 'lucide-react-native'
import {
  McpAppHostError,
  type McpAppDisplayMode
} from '../../../../../src/shared/mcp-apps/mcp-app-protocol'
import type { NativeChatMcpApp } from '../../../../../src/shared/mcp-apps/mcp-app-tool-ui'
import type { McpAppHostHandlers } from '../../../../../src/shared/mcp-apps/mcp-app-view-actions'
import { MarkdownLinkHandlerContext } from '../../../components/markdown/links/markdown-link-handler'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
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

/** One tool call's MCP App view on a phone, under the run's header; enlarged, the same document fills the screen. */
export const MobileNativeChatMcpAppViewCard = memo(function MobileNativeChatMcpAppViewCard(
  props: CardProps
) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  // An older shell cannot carry the view's messages, so nothing is read for it.
  if (!useMobileNativeChatMcpAppViewFrameGrant()) {
    return (
      <View style={styles.card}>
        <CardHeader title={props.app.tool} server={props.app.server} />
        <Text style={styles.notice}>
          {t(
            'chat.nativeChatMcpApp.updateApp',
            'Update the Orca app on this phone to see this view.'
          )}
        </Text>
      </View>
    )
  }
  return <GrantedCard {...props} />
})

type CardProps = {
  source: MobileNativeChatMcpAppViewSource
  callId: string
  app: NativeChatMcpApp
  /** The tool call is over, so its result is in the host's record (or will never be). */
  ended: boolean
}

function CardHeader({ title, server }: { title: string; server: string }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Text style={styles.header} numberOfLines={1}>
      {title} · {server}
    </Text>
  )
}

function GrantedCard({ source, callId, app, ended }: CardProps): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { state, retry } = useMobileNativeChatMcpAppView(source, callId, ended)
  const [height, setHeight] = useState(RESERVED_HEIGHT)
  const [fullscreen, setFullscreen] = useState(false)
  const [callFailure, setCallFailure] = useState<string | null>(null)
  const showIn = useCallback((mode: McpAppDisplayMode): McpAppDisplayMode => {
    const enlarged = mode === 'fullscreen'
    setFullscreen(enlarged)
    return enlarged ? 'fullscreen' : 'inline'
  }, [])
  const handlers = useCardHandlers(source, callId, setCallFailure, showIn)
  const view = state.kind === 'ready' ? state.view : null
  const title = view?.toolDefinition?.title ?? app.tool
  const header = <CardHeader title={title} server={app.server} />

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
          displayMode={fullscreen ? 'fullscreen' : 'inline'}
          handlers={handlers}
          onInlineHeight={setHeight}
          onClose={() => setFullscreen(false)}
          closeLabel={t('common.close', 'Close')}
        />
        {fullscreen ? null : (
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
        )}
      </View>
      {callFailure ? (
        <Text style={styles.notice}>
          {mobileNativeChatMcpAppViewCallFailureText(callFailure, t)}
        </Text>
      ) : null}
    </View>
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
  }
}))
