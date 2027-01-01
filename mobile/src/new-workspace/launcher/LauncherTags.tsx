import { useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { ChevronDown, FileText, Image as ImageIcon, StickyNote, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { SelectionIcon } from '../source-selection/presentation/SmartWorkspaceSourceField'
import type { LauncherTag } from './LauncherBox'
import { launcherStylesSheet, TAG_ICON_SIZE } from './launcher-styles'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import { ReadFirst } from '../../components/bottom-drawer/ReadFirst'

const SHOWN_FILES = 3

const isFile = ({ kind }: LauncherTag) => kind === 'file' || kind === 'image'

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

function Tag({
  tag,
  place,
  locked,
  leaving
}: {
  tag: LauncherTag
  place: number
  locked: boolean
  leaving: (open: () => void) => () => void
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const content = (
    <>
      <View style={styles.tagIcon}>
        <TagIcon kind={tag.kind} />
      </View>
      <Text
        style={styles.tagText}
        numberOfLines={1}
        // A file's extension says what it is.
        ellipsizeMode={isFile(tag) ? 'middle' : 'tail'}
      >
        {tag.label}
      </Text>
    </>
  )
  return (
    // Once more for each place it moves to: the next one's cross lies where the last one was.
    <ReadFirst key={place} alike style={styles.tag}>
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
    </ReadFirst>
  )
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
  const [open, setOpen] = useState(false)
  // Only files fold: a source or a note is never sent unseen, and an upload shows it is running.
  const files = tags.filter(isFile)
  const folded = files.length - SHOWN_FILES
  const shownFiles = open ? files : files.slice(0, SHOWN_FILES)
  const others = tags.filter((tag) => !isFile(tag) && tag.kind !== 'upload')
  const uploads = tags.filter((tag) => tag.kind === 'upload')
  const inOrder = [...others, ...shownFiles, ...uploads]
  const row = (tag: LauncherTag) => (
    <Tag key={tag.key} tag={tag} place={inOrder.indexOf(tag)} locked={locked} leaving={leaving} />
  )
  return (
    <View style={styles.tags}>
      {others.map(row)}
      {shownFiles.map(row)}
      {folded > 0 ? (
        <View style={styles.tag}>
          <Pressable
            style={({ pressed }) => [styles.tagPress, pressed && styles.pressed]}
            accessibilityRole="button"
            // Native and the page both read this one; the page ignores accessibilityState.
            aria-expanded={open}
            onPress={() => setOpen(!open)}
          >
            <Text style={[styles.tagText, styles.tagMoreText]} numberOfLines={1}>
              {open
                ? t('homeWorkspaces.simple.showFewer', 'Show fewer')
                : t('homeWorkspaces.simple.more', '{{count}} more', { count: folded })}
            </Text>
            <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={180}>
              <ChevronDown size={13} color={colors.textSecondary} strokeWidth={2.2} />
            </DisclosureChevron>
          </Pressable>
        </View>
      ) : null}
      {uploads.map(row)}
    </View>
  )
}
