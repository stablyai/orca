import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { FileText, Image as ImageIcon, StickyNote, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { SelectionIcon } from '../source-selection/presentation/SmartWorkspaceSourceField'
import type { LauncherTag } from './LauncherBox'
import { launcherStylesSheet, TAG_ICON_SIZE } from './launcher-styles'

const TAG_ICONS = { file: FileText, image: ImageIcon, note: StickyNote }

function TagIcon({ kind }: { kind: LauncherTag['kind'] }) {
  const color = useMobileColors().textSecondary
  if (kind === 'upload') {
    // The small spinner is 20 pt, larger than the icons beside it.
    return (
      <ActivityIndicator
        size="small"
        color={color}
        style={{ transform: [{ scale: TAG_ICON_SIZE / 20 }] }}
      />
    )
  }
  if (kind === 'file' || kind === 'image' || kind === 'note') {
    const Icon = TAG_ICONS[kind]
    return <Icon size={TAG_ICON_SIZE} color={color} strokeWidth={2} />
  }
  return <SelectionIcon kind={kind} size={TAG_ICON_SIZE} />
}

/** What goes along with the task: attachments, the workspace source and a kept note. */
export function LauncherTags({
  tags,
  locked,
  leaving
}: {
  tags: readonly LauncherTag[]
  locked: boolean
  leaving: (open: () => void) => () => void
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <View style={styles.tags}>
      {tags.map((tag) => {
        const content = (
          <>
            <View style={styles.tagIcon}>
              <TagIcon kind={tag.kind} />
            </View>
            <Text
              style={styles.tagText}
              numberOfLines={1}
              // A file's extension says what it is.
              ellipsizeMode={tag.kind === 'file' || tag.kind === 'image' ? 'middle' : 'tail'}
            >
              {tag.label}
            </Text>
          </>
        )
        return (
          <View key={tag.key} style={styles.tag}>
            {tag.onPress ? (
              <Pressable
                onPress={leaving(tag.onPress)}
                disabled={locked}
                accessibilityRole="button"
                style={({ pressed }) => [styles.tagPress, pressed && styles.pressed]}
              >
                {content}
              </Pressable>
            ) : (
              <View style={styles.tagPress}>{content}</View>
            )}
            {tag.onRemove ? (
              <Pressable
                style={({ pressed }) => [styles.tagRemove, pressed && styles.pressed]}
                onPress={tag.onRemove}
                disabled={locked}
                accessibilityRole="button"
                accessibilityLabel={t('newWorkspace.launcher.removeTag', 'Remove {{name}}', {
                  name: tag.label
                })}
              >
                <X size={TAG_ICON_SIZE} color={colors.textSecondary} strokeWidth={2.2} />
              </Pressable>
            ) : null}
          </View>
        )
      })}
    </View>
  )
}
