import { Pin } from 'lucide-react-native'
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { HomeBotFolder } from './home-bot-folders'

/** Map each Bot/group row key to its first matching folder display name. */
export function buildBotFolderNameByRowKey(folders: readonly HomeBotFolder[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const folder of folders) {
    for (const key of folder.keys) {
      if (!map.has(key)) {
        map.set(key, folder.name)
      }
    }
  }
  return map
}

/**
 * Quiet top-right source tag rendered on line 1 of bot rows in Feed Unread and Recent:
 * shows a pin icon + Pinned label when pinned, else the muted folder name.
 */
export function MobileBotSourceTag(props: { isPinned: boolean; folderName?: string }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)

  if (props.isPinned) {
    return (
      <View style={styles.sourcePin}>
        <Pin size={11} color={colors.textMuted} strokeWidth={2} />
        <Text numberOfLines={1} style={styles.sourceLabel}>
          {t('home.bots.pinnedLabel', 'Pinned')}
        </Text>
      </View>
    )
  }

  if (props.folderName) {
    return (
      <Text
        numberOfLines={1}
        ellipsizeMode="tail"
        style={[styles.sourceLabel, styles.sourceFolder]}
      >
        {props.folderName}
      </Text>
    )
  }

  return null
}

const stylesSheet = themedStyleSheet((colors) => ({
  sourcePin: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    flexShrink: 0
  },
  sourceLabel: {
    ...type.meta,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
    flexShrink: 0
  },
  sourceFolder: {
    maxWidth: 96,
    textAlign: 'right'
  }
}))
