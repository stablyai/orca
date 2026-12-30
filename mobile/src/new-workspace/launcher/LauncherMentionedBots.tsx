import { FlatList, Pressable, Text, View } from 'react-native'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { MobileEdgeFade } from '../../components/list/MobileEdgeFade'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { launcherStylesSheet, MENTIONS_FADE_END, MENTIONS_FADE_START } from './launcher-styles'
import { launcherBotFullName, type LauncherBot } from './use-launcher-bots'

/** The bots an `@` names, beside the one it goes to until one of them is picked. */
export function LauncherMentionedBots(props: {
  bots: readonly LauncherBot[]
  disabled: boolean
  onPick: (botKey: string) => void
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const surface = useMobileColors().answerCardSurface
  const t = useMobileTranslation()
  return (
    <View style={styles.mentions}>
      <FlatList
        horizontal
        data={props.bots}
        extraData={props.disabled}
        keyExtractor={({ key }) => key}
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={6}
        contentContainerStyle={styles.mentionsContent}
        renderItem={({ item }) => (
          <Pressable
            style={({ pressed }) => [styles.mentionTarget, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={t('newWorkspace.launcher.messageBot', 'Message {{name}}', {
              name: launcherBotFullName(item)
            })}
            disabled={props.disabled}
            onPress={() => props.onPick(item.key)}
          >
            <View style={styles.mentionPill}>
              <MobileBotAvatar
                avatar={mobileBotAvatarSource(item.bot, item.hostKey)}
                size={20}
                circular
              />
              <Text style={styles.agentText} numberOfLines={1}>
                {item.name}
                {item.computer ? <Text style={styles.agentDetail}> {item.computer}</Text> : null}
              </Text>
            </View>
          </Pressable>
        )}
      />
      <MobileEdgeFade edge="left" size={MENTIONS_FADE_START} color={surface} />
      <MobileEdgeFade edge="right" size={MENTIONS_FADE_END} color={surface} />
    </View>
  )
}
