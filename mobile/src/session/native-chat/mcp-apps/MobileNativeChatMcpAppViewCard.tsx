import { memo, useRef, useCallback, useContext, useMemo, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { useMobileNativeChatRowPin } from '../transcript/viewport/mobile-native-chat-row-pin'
import { Maximize2 } from 'lucide-react-native'
import type { McpAppDisplayMode } from '../../../../../src/shared/native-chat/mcp-apps/mcp-app-host-extras'
import type { NativeChatMcpAppRef } from '../../../../../src/shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { McpAppHostHandlers } from './mobile-native-chat-mcp-app-view-exchange'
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
  viewId: string | undefined,
  onCallOutcome: (failure: string | null) => void,
  uncertain: React.RefObject<boolean>,
  onDisplayMode: (mode: McpAppDisplayMode) => McpAppDisplayMode
): McpAppHostHandlers {
  const openLink = useContext(MarkdownLinkHandlerContext)
  return useMemo<McpAppHostHandlers>(
    () => ({
      callTool: async (name, args) => {
        if (uncertain.current) {
          throw new Error(mobileNativeChatMcpAppViewCallFailureText('unknown'))
        }
        const reply = await callMobileNativeChatMcpAppViewTool(source, callId, viewId, name, args)
        if (!uncertain.current) {
          uncertain.current = !reply.ok && reply.code === 'unknown'
          onCallOutcome(reply.ok ? null : reply.code)
        }
        if (reply.ok) {
          return reply.result
        }
        throw new Error(reply.message || mobileNativeChatMcpAppViewCallFailureText(reply.code))
      },
      readResource: async (uri) => {
        const reply = await readMobileNativeChatMcpAppViewResource(source, callId, viewId, uri)
        if (reply.ok) {
          return { contents: reply.contents }
        }
        throw new Error(reply.message || mobileNativeChatMcpAppViewCallFailureText(reply.code))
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
    [callId, viewId, uncertain, onCallOutcome, onDisplayMode, openLink, source]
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
            'session.nativeChatMcpApp.updateApp',
            'Update the Orca app on this phone to see this view.'
          )}
        </Text>
      </View>
    )
  }
  return <ExpandableCard {...props} />
})

type CardProps = {
  source: MobileNativeChatMcpAppViewSource
  callId: string
  app: NativeChatMcpAppRef
  collapsed: boolean
}

function CardHeader({ title, server }: { title: string; server: string }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Text style={styles.header} numberOfLines={1}>
      {title} · {server}
    </Text>
  )
}

function ExpandableCard(props: CardProps): React.JSX.Element {
  const [expanded, setExpanded] = useState(!props.collapsed)
  const [opened, setOpened] = useState(!props.collapsed)
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => {
          setOpened(true)
          setExpanded(!expanded)
        }}
      >
        <Text style={styles.header}>
          {expanded
            ? t('session.nativeChatMcpApp.collapse', 'Collapse')
            : t('session.nativeChatMcpApp.show', 'Show {{server}} app', {
                server: props.app.server
              })}
        </Text>
      </Pressable>
      {opened ? (
        <View style={!expanded && styles.collapsed}>
          <GrantedCard {...props} />
        </View>
      ) : null}
    </View>
  )
}

function GrantedCard({ source, callId, app }: CardProps): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { state, retry } = useMobileNativeChatMcpAppView(source, callId, app.revision, app.viewId)
  const [height, setHeight] = useState(RESERVED_HEIGHT)
  const [fullscreen, setFullscreen] = useState(false)
  const [callFailure, setCallFailure] = useState<string | null>(null)
  const showIn = useCallback((mode: McpAppDisplayMode): McpAppDisplayMode => {
    const enlarged = mode === 'fullscreen'
    setFullscreen(enlarged)
    return enlarged ? 'fullscreen' : 'inline'
  }, [])
  const uncertain = useRef(false)
  const outcome = useCallback((failure: string | null) => {
    setCallFailure(failure)
    if (failure) {
      setFullscreen(false)
    }
  }, [])
  const handlers = useCardHandlers(source, callId, app.viewId, outcome, uncertain, showIn)
  useMobileNativeChatRowPin(fullscreen && state.kind === 'ready')
  const view = state.kind === 'ready' ? state.view : null
  const title = typeof view?.tool?.title === 'string' ? view.tool.title : app.tool
  const header = <CardHeader title={title} server={app.server} />

  if (state.kind === 'failed') {
    return (
      <Pressable
        onPress={retry}
        accessibilityRole="button"
        accessibilityHint={t('session.nativeChatMcpApp.retryHint', 'Tries to load it again')}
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
            'session.nativeChatMcpApp.needsNetwork',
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
              'session.nativeChatMcpApp.openFullscreen',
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
        <View accessibilityRole="alert">
          <Text style={styles.notice}>
            {mobileNativeChatMcpAppViewCallFailureText(callFailure, t)}
          </Text>
          {callFailure === 'unknown' ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                uncertain.current = false
                setCallFailure(null)
              }}
            >
              <Text style={styles.header}>
                {t('session.nativeChatMcpApp.checked', 'I checked the result')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  collapsed: { display: 'none' },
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
