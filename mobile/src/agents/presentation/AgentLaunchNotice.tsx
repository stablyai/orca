import { useState } from 'react'
import { useHostUpdateToast } from '../../host-update-notice/HostUpdateNotice'
import type { StyleProp, TextStyle } from 'react-native'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileAgentLaunchAvailability } from '../../session/agent-launch/mobile-agent-launch-availability'
import {
  useLaunchedAgentOpener,
  type LaunchedAgentOpens
} from '../../session/agent-launch/launched-agent-opener'
import { Text } from '../../ui/components/Text'
import { Pressable, Text as BareText, View } from '../../ui/primitives'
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
    <View className="gap-1">
      {confirmation ? (
        <Text variant="footnote" tone="success">
          {confirmation}
        </Text>
      ) : null}
      {/* The caller's error style, as it gives it. */}
      {message ? <BareText style={errorStyle}>{message}</BareText> : null}
      {note ? (
        <Text variant="footnote" tone="muted">
          {note}
        </Text>
      ) : null}
      {needsUpdate && update.action ? (
        <View className={CONTROLS}>
          <NoticeLink label={update.action.label} onPress={update.action.onPress} />
        </View>
      ) : null}
      {undeliveredPrompt || (opens && openAgent) ? (
        <View className={CONTROLS}>
          {undeliveredPrompt ? (
            <NoticeLink
              label={copyLabel}
              accessibilityLabel={t('components.agentLaunchNotice.copyPrompt', 'Copy prompt')}
              onPress={() => {
                clipboard.writeText(undeliveredPrompt).then(
                  () => setCopyState({ prompt: undeliveredPrompt, status: 'copied' }),
                  () => setCopyState({ prompt: undeliveredPrompt, status: 'failed' })
                )
              }}
            />
          ) : null}
          {opens && openAgent ? (
            <NoticeLink
              label={t('automations.mobile.openAgent', 'Open agent')}
              onPress={openAgent}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

// Side by side, so two full-height tap areas never stack into each other.
const CONTROLS = 'flex-row flex-wrap gap-x-4'

function NoticeLink(props: { label: string; accessibilityLabel?: string; onPress: () => void }) {
  return (
    <Pressable
      className="min-h-11 min-w-11 justify-center"
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
    >
      {({ pressed }) => (
        <Text
          variant="footnote"
          weight="semibold"
          tone="brand"
          className={pressed ? 'opacity-85' : undefined}
        >
          {props.label}
        </Text>
      )}
    </Pressable>
  )
}
