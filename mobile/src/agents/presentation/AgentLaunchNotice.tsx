import { useState } from 'react'
import { useHostUpdateToast } from '../../host-update-notice/HostUpdateNotice'
import { Pressable, Text, View, type StyleProp, type TextStyle } from 'react-native'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileAgentLaunchAvailability } from '../../session/agent-launch/mobile-agent-launch-availability'
import {
  useLaunchedAgentOpener,
  type LaunchedAgentOpens
} from '../../session/agent-launch/launched-agent-opener'
import { spacing, typography, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
type Props = {
  availability: MobileAgentLaunchAvailability
  /** The confirmation that the agent started with its prompt. */
  success: string | null
  error: string | null
  /** A launch found the computer's Orca too old to start an agent from a phone. */
  hostUpdate?: boolean
  /** The host's note on a launch that went ahead; secondary text, not an error. */
  warning: string | null
  /** The prompt of an agent that started without it, offered for the user to paste in. */
  undeliveredPrompt: string | null
  /** The pane the launched agent runs in; the notice links to it. */
  opens?: LaunchedAgentOpens | null
  errorStyle: StyleProp<TextStyle>
}

/** The status line under an AI button that starts an agent with a prompt. */
export function AgentLaunchNotice({
  availability,
  success,
  error,
  hostUpdate = false,
  warning,
  undeliveredPrompt,
  opens = null,
  errorStyle
}: Props) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const clipboard = useClipboardWriter()
  const openAgent = useLaunchedAgentOpener(opens)
  // Too old to start an agent from a phone: the shared update line, with its Update link.
  const update = useHostUpdateToast()
  const needsUpdate = availability === 'update-required' || hostUpdate
  const [copyState, setCopyState] = useState<{
    prompt: string
    status: 'copied' | 'failed'
  } | null>(null)
  const availabilityMessage = needsUpdate
    ? update.message
    : availability === 'unverified'
      ? t(
          'components.agentLaunchNotice.statusUnreadable',
          "Could not read this host's status. Retrying…"
        )
      : null
  const message = availabilityMessage ?? error
  const note = availabilityMessage ? null : warning
  const confirmation = message ? null : success
  if (!message && !note && !confirmation) {
    return null
  }
  const copyLabel =
    copyState && copyState.prompt === undeliveredPrompt
      ? copyState.status === 'copied'
        ? t('common.copied', 'Copied')
        : t('components.agentLaunchNotice.copyFailed', "Couldn't copy")
      : t('components.agentLaunchNotice.copyPrompt', 'Copy prompt')
  return (
    <View style={styles.notice}>
      {confirmation ? <Text style={styles.successText}>{confirmation}</Text> : null}
      {message ? <Text style={errorStyle}>{message}</Text> : null}
      {note ? <Text style={styles.warningText}>{note}</Text> : null}
      {needsUpdate && update.action ? (
        <View style={styles.controls}>
          <Pressable
            style={({ pressed }) => [styles.control, pressed && pressedStyle]}
            onPress={update.action.onPress}
            accessibilityRole="button"
          >
            <Text style={styles.linkText}>{update.action.label}</Text>
          </Pressable>
        </View>
      ) : null}
      {undeliveredPrompt || (opens && openAgent) ? (
        <View style={styles.controls}>
          {undeliveredPrompt ? (
            <Pressable
              style={({ pressed }) => [styles.control, pressed && pressedStyle]}
              onPress={() => {
                clipboard.writeText(undeliveredPrompt).then(
                  () => setCopyState({ prompt: undeliveredPrompt, status: 'copied' }),
                  () => setCopyState({ prompt: undeliveredPrompt, status: 'failed' })
                )
              }}
              accessibilityRole="button"
              accessibilityLabel={t('components.agentLaunchNotice.copyPrompt', 'Copy prompt')}
            >
              <Text style={styles.linkText}>{copyLabel}</Text>
            </Pressable>
          ) : null}
          {opens && openAgent ? (
            <Pressable
              style={({ pressed }) => [styles.control, pressed && pressedStyle]}
              onPress={openAgent}
              accessibilityRole="button"
            >
              <Text style={styles.linkText}>{t('automations.mobile.openAgent', 'Open agent')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  notice: {
    gap: spacing.xs
  },
  // Side by side, so two full-height tap areas never stack into each other.
  controls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.lg
  },
  control: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center'
  },
  successText: {
    color: colors.statusGreen,
    fontSize: typography.metaSize
  },
  warningText: {
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  linkText: {
    color: colors.accentBlue,
    fontSize: typography.metaSize,
    fontWeight: '600'
  }
}))
