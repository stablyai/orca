// Under the owner's Orca-typed message on the phone: its Slack post's Posting or failed line.
import { CircleAlert } from 'lucide-react-native'
import { MobileConnectorSourceIcon } from '../../../bots/MobileConnectorSourceIcon'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { Pressable, View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'

const LINE_CLASS = 'mt-0.5 flex-row items-center gap-2 self-end'
import { slackMirrorPostLine } from '../../../../../src/shared/connectors/slack-mirror-post-line'
import { useMobileSlackMirrorContext } from './use-mobile-slack-mirror'
import { useMobileSlackMirrorCopy } from './mobile-slack-mirror-copy'

/** Under the owner's Orca-typed message: Posting to Slack…, or Not posted with Retry and Dismiss. */
export function MobileSlackMirrorPostLine({
  messageId
}: {
  messageId: string
}): React.JSX.Element | null {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const say = useMobileSlackMirrorCopy()
  const mirror = useMobileSlackMirrorContext()
  const line = slackMirrorPostLine(mirror?.link.mirrorPosts?.[messageId])
  if (!mirror || !line) {
    return null
  }
  if (line.kind === 'posting') {
    return (
      <View className={LINE_CLASS}>
        <MobileConnectorSourceIcon source="slack" size={16} />
        <Text variant="caption" tone="muted">
          {say(line.copy)}
        </Text>
      </View>
    )
  }
  return (
    <View className={LINE_CLASS}>
      <Icon icon={CircleAlert} size={16} color={colors.dangerText} />
      <Text variant="caption" tone="danger">
        {say(line.copy)}
      </Text>
      {mirror.link.mirrorBlocked ? null : (
        <Pressable
          onPress={() => void mirror.post(messageId, 'retry')}
          hitSlop={8}
          className="active:opacity-85"
        >
          <Text variant="caption" weight="medium" tone="muted">
            {t('components.native-chat.slackMirror.retry', 'Retry')}
          </Text>
        </Pressable>
      )}
      <Pressable
        onPress={() => void mirror.post(messageId, 'dismiss')}
        hitSlop={8}
        className="active:opacity-85"
      >
        <Text variant="caption" weight="medium" tone="muted">
          {t('components.native-chat.dismissDeliveryNotice', 'Dismiss')}
        </Text>
      </Pressable>
    </View>
  )
}
