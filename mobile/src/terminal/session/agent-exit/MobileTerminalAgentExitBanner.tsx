import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { feedback, radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { formatAgentTypeLabel } from '../../../../../src/shared/agent-status/presentation/agent-type-label'
import { mobileNativeChatAgentRestartFailureText } from '../../../session/native-chat/status/mobile-native-chat-agent-restart-copy'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'

type BannerAction = { label: string; onPress: () => void; primary?: boolean; disabled?: boolean }

/** Offers a terminal's exited agent back from the terminal view; the host's read carries no exit code. */
export function MobileTerminalAgentExitBanner({
  controller
}: {
  controller: Pick<
    MobileSessionController,
    'terminalAgentWatched' | 'nativeChatController' | 'activeSessionTab'
  >
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const { terminalAgentWatched, nativeChatController, activeSessionTab } = controller
  const tracked = terminalAgentWatched ? nativeChatController.nativeChatAgentPresence : undefined
  const agent =
    nativeChatController.nativeChatAgent ??
    (activeSessionTab?.type === 'terminal'
      ? (activeSessionTab.agentStatus?.agentType ?? null)
      : null)
  const exit = tracked?.presence.exit
  const restart = tracked?.restart
  if (!exit || !restart || !agent || exit.at === dismissedAt) {
    return null
  }
  const label = formatAgentTypeLabel(agent)
  const phase = restart.phase
  const restarting = phase.kind === 'restarting'
  const text = restarting
    ? phase.mode === 'resume'
      ? t('chat.agentPresence.resuming', 'Resuming {{agent}}…', { agent: label })
      : t('chat.agentPresence.starting', 'Starting a new {{agent}} session…', { agent: label })
    : phase.kind === 'failed'
      ? mobileNativeChatAgentRestartFailureText(phase.reason, label, t)
      : t('terminal.agentExit.exited', '{{agent}} is no longer running in this terminal.', {
          agent: label
        })
  const actions: BannerAction[] = [
    ...(restart.canResume
      ? [
          {
            label: t('terminal.agentExit.resumePreviousChat', 'Resume previous chat'),
            onPress: () => restart.restart('resume'),
            primary: true,
            disabled: restarting
          }
        ]
      : []),
    {
      label: t('chat.agentPresence.startNewSession', 'Start new session'),
      onPress: () => restart.restart('fresh'),
      primary: !restart.canResume,
      disabled: restarting
    },
    ...(restarting
      ? []
      : [{ label: t('common.close', 'Close'), onPress: () => setDismissedAt(exit.at) }])
  ]
  return (
    <View style={styles.banner}>
      <Text style={styles.text} accessibilityLiveRegion="polite">
        {text}
      </Text>
      <View style={styles.actions}>
        {actions.map((action) => (
          <Pressable
            key={action.label}
            accessibilityRole="button"
            accessibilityState={{ disabled: action.disabled === true }}
            disabled={action.disabled}
            onPress={action.onPress}
            style={({ pressed }) => [
              styles.pill,
              action.primary && styles.primaryPill,
              action.disabled && styles.pillDisabled,
              pressed && styles.pillPressed
            ]}
          >
            <Text style={[styles.pillLabel, action.primary && styles.primaryPillLabel]}>
              {action.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  banner: {
    position: 'absolute',
    top: spacing.sm,
    left: spacing.sm,
    right: spacing.sm,
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  text: {
    color: colors.textPrimary,
    fontSize: typography.metaSize
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm
  },
  pill: {
    justifyContent: 'center',
    height: 28,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    backgroundColor: colors.bgBase,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  primaryPill: {
    backgroundColor: colors.surfaceBright,
    borderColor: colors.surfaceBright
  },
  primaryPillLabel: {
    color: colors.bgBase
  },
  pillDisabled: {
    opacity: 0.5
  },
  pillPressed: {
    opacity: feedback.pressedOpacity
  },
  pillLabel: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    fontWeight: '600'
  }
}))
