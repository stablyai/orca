import { CloudOff } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Button } from '../../../../ui/components/Button'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { View } from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'
import type { MobileNativeChatHostOutage } from '../../status/mobile-native-chat-host-outage'

/** The line above a locked composer: why it waits, or which host is out. */
export function MobileNativeChatInputLockStatus({
  lockReason,
  waitingText,
  hostOutage
}: {
  lockReason: MobileNativeChatInputLockReason | null
  waitingText: string
  hostOutage: MobileNativeChatHostOutage | null
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const outage =
    lockReason === 'disconnected' || lockReason === 'unreachable' || hostOutage?.holdsSends
      ? hostOutage
      : null
  const text = lockReason === 'waiting' ? waitingText : (outage?.text ?? null)
  // Why always mounted: the polite live region must exist before its text changes.
  return (
    <View className={text ? 'flex-row items-center gap-2 px-4 pb-1' : undefined}>
      {text && outage?.holdsSends ? (
        <Icon icon={CloudOff} size={16} color={colors.mutedForeground} />
      ) : null}
      <Text
        variant="caption"
        tone="muted"
        className={text ? 'shrink' : undefined}
        accessibilityLiveRegion="polite"
      >
        {text}
      </Text>
      {outage?.onReconnect ? (
        <Button
          label={t('common.offline.reconnect', 'Reconnect')}
          variant="secondary"
          size="sm"
          onPress={outage.onReconnect}
        />
      ) : null}
    </View>
  )
}
