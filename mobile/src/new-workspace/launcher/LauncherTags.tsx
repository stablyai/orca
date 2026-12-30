import { Pressable, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { LauncherBoxModel } from './LauncherBox'
import { launcherStylesSheet } from './launcher-styles'

/** What goes along with the task: attachments, the workspace source and a kept note. */
export function LauncherTags({
  tags,
  locked,
  leaving
}: {
  tags: LauncherBoxModel['tags']
  locked: boolean
  leaving: (open: () => void) => () => void
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <View style={styles.tags}>
      {tags.map((tag) => (
        <View key={tag.key} style={styles.tag}>
          <Pressable
            onPress={tag.onPress && leaving(tag.onPress)}
            disabled={!tag.onPress || locked}
            accessibilityRole={tag.onPress ? 'button' : undefined}
            style={styles.tagPress}
          >
            <Text style={styles.tagText} numberOfLines={1}>
              {tag.label}
            </Text>
          </Pressable>
          {tag.onRemove ? (
            <Pressable
              style={styles.tagRemove}
              onPress={tag.onRemove}
              disabled={locked}
              accessibilityRole="button"
              accessibilityLabel={t('newWorkspace.launcher.removeTag', 'Remove {{name}}', {
                name: tag.label
              })}
            >
              <X size={15} color={colors.skillToken} strokeWidth={2.2} />
            </Pressable>
          ) : null}
        </View>
      ))}
    </View>
  )
}
