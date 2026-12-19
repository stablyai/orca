import { memo, useEffect, useSyncExternalStore, useCallback, useMemo, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { useMobileNativeChatRowPin } from '../transcript/viewport/mobile-native-chat-row-pin'
import { Maximize2 } from 'lucide-react-native'
import type { McpAppDisplayMode } from '../../../../../src/shared/native-chat/mcp-apps/mcp-app-host-extras'
import type { NativeChatMcpAppRef } from '../../../../../src/shared/native-chat/mcp-apps/native-chat-mcp-app'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { mobileNativeChatMcpAppViewNeedsNetwork } from './mobile-native-chat-mcp-app-view-exchange'
import { useMcpAppCardHandlers } from './use-mcp-app-card-handlers'
import {
  acknowledgeMobileMcpAppCall,
  inspectMobileMcpAppCall
} from './mobile-native-chat-mcp-app-view-read'
import { mobileMcpAppOutcome } from './mobile-native-chat-mcp-app-outcome'
import type { MobileNativeChatMcpAppViewSource } from './mobile-native-chat-mcp-app-view-source'
import {
  mobileNativeChatMcpAppViewCallFailureText,
  mobileNativeChatMcpAppViewFailureText
} from './mobile-native-chat-mcp-app-view-text'
import { MobileNativeChatMcpAppViewFrame } from './MobileNativeChatMcpAppViewFrame'
import { useMobileNativeChatMcpAppView } from './use-mobile-native-chat-mcp-app-view'
import { useMobileNativeChatMcpAppViewFrameGrant } from './use-mobile-native-chat-mcp-app-view-frame-grant'

const RESERVED_HEIGHT = 240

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
  const { callId, app } = props
  const source = useMemo(
    () => (app.legacyRow ? { ...props.source, legacyRow: app.legacyRow } : props.source),
    [props.source, app.legacyRow]
  )
  const uncertain = useMemo(
    () => mobileMcpAppOutcome(source, callId, app.viewId),
    [source, callId, app.viewId]
  )
  const pending = useSyncExternalStore(uncertain.subscribe, uncertain.snapshot)
  useEffect(() => {
    if (pending && !pending.receipt && !pending.cleanup) {
      void uncertain
        .recover(pending, () => inspectMobileMcpAppCall(source, callId, app.viewId))
        .catch(() => {})
    }
  }, [uncertain, pending, source, callId, app.viewId])
  async function checkPending() {
    if (!pending) {
      return
    }
    // A recovered receipt needs its own explicit confirmation, with the actual tool visible.
    if (
      !pending.cleanup &&
      !pending.receipt &&
      !(await uncertain.recover(
        pending,
        () => inspectMobileMcpAppCall(source, callId, app.viewId),
        true
      ))
    ) {
      return
    }
    await uncertain.acknowledge(pending, (receipt) =>
      acknowledgeMobileMcpAppCall(source, callId, app.viewId, receipt)
    )
  }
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
      {pending ? (
        <View accessibilityRole="alert">
          <Text style={styles.notice}>
            {pending.cleanup
              ? t(
                  'session.nativeChatMcpApp.cleanup',
                  'The phone could not clear the local reservation. Retry cleanup without running the tool again.'
                )
              : pending.delivered
                ? t(
                    'session.nativeChatMcpApp.unconfirmed',
                    'Result received. Retry the receipt confirmation without running the tool again.'
                  )
                : mobileNativeChatMcpAppViewCallFailureText('unknown', t)}
            {pending.tool ? '\n' + pending.tool : null}
          </Text>
          <Pressable accessibilityRole="button" onPress={() => void checkPending().catch(() => {})}>
            <Text style={styles.header}>
              {pending.cleanup
                ? t('session.nativeChatMcpApp.retryCleanup', 'Retry cleanup')
                : pending.delivered
                  ? t('session.nativeChatMcpApp.retryReceipt', 'Retry confirmation')
                  : t('session.nativeChatMcpApp.checked', 'I checked the result')}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {opened ? (
        <View style={!expanded && styles.collapsed}>
          <GrantedCard {...props} source={source} uncertain={uncertain} pending={!!pending} />
        </View>
      ) : null}
    </View>
  )
}

function GrantedCard({
  source,
  callId,
  app,
  uncertain,
  pending
}: CardProps & {
  uncertain: ReturnType<typeof mobileMcpAppOutcome>
  pending: boolean
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { state, retry } = useMobileNativeChatMcpAppView(source, callId, app.revision, app.viewId)
  const [height, setHeight] = useState(RESERVED_HEIGHT)
  const [fullscreen, setFullscreen] = useState(false)
  if (pending && fullscreen) {
    setFullscreen(false)
  }
  const [failure, setCallFailure] = useState<string | null>(null)
  const busy = useSyncExternalStore(uncertain.subscribe, uncertain.busy)
  const callFailure = pending ? null : busy ? 'busy' : failure
  const showIn = useCallback(
    (mode: McpAppDisplayMode): McpAppDisplayMode => {
      const enlarged = mode === 'fullscreen' && !uncertain.snapshot()
      setFullscreen(enlarged)
      return enlarged ? 'fullscreen' : 'inline'
    },
    [uncertain]
  )
  const outcome = useCallback((failure: string | null) => {
    if (failure !== 'busy') {
      setCallFailure(failure)
    }
    if (failure) {
      setFullscreen(false)
    }
  }, [])
  const handlers = useMcpAppCardHandlers(source, callId, app.viewId, outcome, uncertain, showIn)
  useMobileNativeChatRowPin(fullscreen && state.kind === 'ready', setFullscreen)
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
      {view.toolsDisabled ? (
        <Text style={styles.notice}>
          {t(
            'session.nativeChatMcpApp.newView',
            'Tool calls are disabled on this older card. Ask the agent for a new app view.'
          )}
        </Text>
      ) : null}
      <View style={[styles.frame, { height }]}>
        <MobileNativeChatMcpAppViewFrame
          key={view.unavailable ? 'fallback' : 'app'}
          view={view}
          title={title}
          displayMode={fullscreen ? 'fullscreen' : 'inline'}
          handlers={handlers}
          onInlineHeight={setHeight}
          onClose={() => setFullscreen(false)}
          closeLabel={t('common.close', 'Close')}
        />
        {fullscreen || pending ? null : (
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
