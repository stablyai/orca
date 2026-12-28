import { FlatList, Pressable, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { launcherStylesSheet } from './launcher-styles'
import type { LauncherBot } from './use-launcher-bots'

/** The bots a message can go to, one tap away above the box. Tapping the picked one goes back to the agent. */
export function LauncherBotStrip(props: {
  bots: readonly LauncherBot[]
  hostKey: string | undefined
  pickedId: string | null
  disabled: boolean
  onPick: (botId: string | null) => void
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { pickedId } = props
  return (
    <FlatList
      horizontal
      data={props.bots}
      extraData={`${pickedId}:${props.disabled}`}
      keyExtractor={(bot) => bot.id}
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      initialNumToRender={8}
      style={styles.botStrip}
      contentContainerStyle={styles.botStripContent}
      ListHeaderComponent={
        <Text style={styles.botStripLabel}>{t('newWorkspace.launcher.chatWith', 'Chat with')}</Text>
      }
      renderItem={({ item: bot }) => {
        const picked = bot.id === pickedId
        return (
          <Pressable
            style={({ pressed }) => [styles.botTarget, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityState={{ selected: picked, disabled: props.disabled }}
            accessibilityLabel={t('newWorkspace.launcher.messageBot', 'Message {{name}}', {
              name: bot.name
            })}
            disabled={props.disabled}
            onPress={() => props.onPick(picked ? null : bot.id)}
          >
            <View style={[styles.botPill, picked && styles.botPillPicked]}>
              <MobileBotAvatar
                avatar={mobileBotAvatarSource(bot, props.hostKey)}
                size={22}
                circular
              />
              <Text
                style={[styles.botPillText, picked && styles.botPillTextPicked]}
                numberOfLines={1}
              >
                {bot.name}
              </Text>
              {picked ? <X size={14} color={colors.bgBase} strokeWidth={2.4} /> : null}
            </View>
          </Pressable>
        )
      }}
    />
  )
}
