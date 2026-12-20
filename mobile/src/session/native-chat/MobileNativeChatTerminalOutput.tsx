import { useRef } from 'react'
import { ScrollView, Text, View, type ScrollViewInstance } from 'react-native'
import { terminalSafeLine } from '../../../../src/shared/terminal/output/terminal-safe-text'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteShown } from '../../navigation/route-shown'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import { nativeChatTerminalOutputRead } from '../../terminal/session/mobile-session-terminal-operations'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { runRpcOperation } from '../../transport/rpc/rpc-operation'

const terminalOutput = defineHostQuery({
  family: 'terminal.output',
  gcTime: 0,
  retry: false,
  fetch: async (client, _target, { terminal }: { terminal: string }) => {
    // Cursor reads omit partial lines and miss in-place redraws. Replace the bounded host preview.
    const result = await runRpcOperation(client, nativeChatTerminalOutputRead, {
      terminal,
      limit: 2000
    })
    if (result.terminal.handle !== terminal) {
      throw new Error('Terminal handle mismatch')
    }
    return {
      text: result.terminal.tail.map(terminalSafeLine).join('\n').trimEnd(),
      clipped: result.terminal.truncated || result.terminal.limited
    }
  }
})

export function MobileNativeChatTerminalOutput({
  hostId,
  source,
  terminal,
  connected,
  conversation
}: {
  hostId: string
  source: { client: RpcClient; worktreeId: string }
  terminal: string
  conversation: boolean
  connected: boolean
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const shown = useRouteShown()
  const { data, isError } = useHostQuery(
    terminalOutput,
    { hostId, client: source.client },
    { exec, worktree: source.worktreeId },
    { terminal },
    { enabled: shown && connected, refetchInterval: 2000 }
  )
  const scroll = useRef<ScrollViewInstance>(null)
  const following = useRef(true)
  const followOutput = () => {
    if (following.current) {
      scroll.current?.scrollToEnd({ animated: false })
    }
  }
  const title = conversation
    ? t('session.nativeChatToggleAction.output', 'Terminal output')
    : t('session.nativeChatToggleAction.readOnly', 'Read-only terminal output')
  return (
    <View style={styles.root}>
      <Text style={styles.heading}>{title}</Text>
      {isError || !connected ? (
        <Text style={styles.error}>
          {t('session.nativeChatToggleAction.readFailed', 'Could not refresh terminal output')}
        </Text>
      ) : null}
      <ScrollView
        ref={scroll}
        onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
          following.current =
            contentOffset.y + layoutMeasurement.height >= contentSize.height - type.code.lineHeight
        }}
        scrollEventThrottle={16}
        onLayout={followOutput}
        onContentSizeChange={followOutput}
      >
        {data?.clipped ? (
          <Text style={styles.heading}>
            {t('session.nativeChatToggleAction.recentOnly', 'Only recent output is available')}
          </Text>
        ) : null}
        {data?.text ? (
          <Text selectable style={styles.output}>
            {data.text}
          </Text>
        ) : !isError && connected ? (
          <Text style={styles.heading}>
            {t('session.nativeChatToggleAction.waiting', 'Waiting for terminal output…')}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: { flex: 1, backgroundColor: colors.chatCanvas, padding: spacing.lg, gap: spacing.sm },
  heading: { ...type.chatMeta, color: colors.textSecondary },
  error: { ...type.chatMeta, color: colors.statusRed },
  output: { ...type.code, color: colors.textPrimary }
}))
