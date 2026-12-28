import { FlatList, Pressable, Text, View } from 'react-native'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { launcherStylesSheet } from './launcher-styles'
import type { LauncherBot } from './use-launcher-bots'

/** The bots an `@` names, where the agent's button was: who it goes to is always picked in one place. */
export function LauncherMentionedBots(props: {
  bots: readonly LauncherBot[]
  hostKey: string | undefined
  disabled: boolean
  onPick: (botId: string) => void
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const t = useMobileTranslation()
  return (
    <FlatList
      horizontal
      data={props.bots}
      extraData={props.disabled}
      keyExtractor={(bot) => bot.id}
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      initialNumToRender={6}
      style={styles.mentions}
      contentContainerStyle={styles.mentionsContent}
      renderItem={({ item: bot }) => (
        <Pressable
          style={({ pressed }) => [styles.mentionTarget, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={t('newWorkspace.launcher.messageBot', 'Message {{name}}', {
            name: bot.name
          })}
          disabled={props.disabled}
          onPress={() => props.onPick(bot.id)}
        >
          <View style={styles.mentionPill}>
            <MobileBotAvatar
              avatar={mobileBotAvatarSource(bot, props.hostKey)}
              size={20}
              circular
            />
            <Text style={styles.agentText} numberOfLines={1}>
              {bot.name}
            </Text>
          </View>
        </Pressable>
      )}
    />
  )
}
