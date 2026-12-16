import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import {
  NATIVE_CHAT_TURN_DIFF_FILE_LIMIT,
  nativeChatTurnDiffEditFile,
  type NativeChatTurnDiff,
  type NativeChatTurnDiffFile
} from '../../../../../../src/shared/native-chat/tools/native-chat-turn-diffs'
import { MobileNativeChatDiffCard } from './MobileNativeChatDiffCard'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { TOOL_GLYPH_SIZE, TOOL_ROW_HEIGHT, toolType } from './mobile-native-chat-tool-styles'
import { MobileNativeChatToolGlyph } from './MobileNativeChatToolIcon'
import {
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  turnLineHit
} from '../messages/mobile-native-chat-message-styles'
import { nativeChatEditFileBaseName } from '../../../../../../src/shared/native-chat/tools/native-chat-edit-model'
import { visibleWithOverflow } from '../../../../../../src/shared/list-overflow'

function FileRow({
  file,
  fontScale
}: {
  file: NativeChatTurnDiffFile
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const [open, setOpen] = useMobileNativeChatDisclosure(
    `turn-diff:${file.edits[0]?.target.messageId}:${file.path}`,
    false
  )
  const type = toolType(fontScale)
  const name = nativeChatEditFileBaseName(file.path)
  return (
    <View>
      <Pressable
        style={({ pressed }) => [styles.file, pressed && pressedStyle]}
        accessibilityRole="button"
        accessibilityLabel={file.path}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
      >
        <Text style={[styles.path, type.meta]} numberOfLines={1}>
          {name}
        </Text>
        <Text style={[styles.directory, type.meta]} numberOfLines={1}>
          {file.path.slice(0, -name.length)}
        </Text>
        <Text style={[styles.added, type.meta]}>+{file.added}</Text>
        <Text style={[styles.removed, type.meta]}>-{file.removed}</Text>
        <ChevronRight
          size={14 * fontScale}
          color={colors.textMuted}
          style={open ? styles.open : undefined}
        />
      </Pressable>
      {open
        ? file.edits.map((edit) => {
            const patch = nativeChatTurnDiffEditFile(edit)
            const key = `turn-diff-card:${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}`
            return patch ? (
              <MobileNativeChatDiffCard
                key={key}
                file={patch}
                fontScale={fontScale}
                initialOpen
                disclosureKey={key}
                rootIdentity={key}
              />
            ) : null
          })
        : null}
    </View>
  )
}

/** A turn's file changes as one quiet line, "Changed 3 files +12 −4 ›", which opens to the files. */
export function MobileNativeChatTurnDiffRollup({
  diff,
  fontScale,
  inRow = false
}: {
  diff: NativeChatTurnDiff
  fontScale: number
  /** Inside the reply's row, which already holds the screen inset. */
  inRow?: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const turnKey = diff.files[0]?.edits[0]?.target.messageId
  const [open, setOpen] = useMobileNativeChatDisclosure(`turn-diff-open:${turnKey}`, false)
  const [showAll, setShowAll] = useMobileNativeChatDisclosure(`turn-diff-files:${turnKey}`, false)
  const { visible: files, hiddenCount: remaining } = visibleWithOverflow(
    diff.files,
    showAll ? diff.files.length : NATIVE_CHAT_TURN_DIFF_FILE_LIMIT
  )
  const type = toolType(fontScale)
  return (
    <View style={inRow ? undefined : styles.rollup}>
      <Pressable
        style={({ pressed }) => [styles.summary, pressed && pressedStyle]}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
      >
        {/* One row shape: the glyph on the icon column, the words on the text column. */}
        <View style={styles.glyph}>
          <MobileNativeChatToolGlyph
            name="pencil"
            size={TOOL_GLYPH_SIZE * fontScale}
            color={colors.textMuted}
          />
        </View>
        <Text style={[styles.label, type.row]} numberOfLines={1}>
          {t('components.native-chat.turnDiff.changed', 'Changed {{count}} files', {
            count: diff.files.length,
            defaultValue_one: 'Changed {{count}} file'
          })}
        </Text>
        <Text style={[styles.added, styles.counts, type.meta]}>+{diff.added}</Text>
        <Text style={[styles.removed, type.meta]}>−{diff.removed}</Text>
        {diff.truncated ? (
          <Text style={[styles.label, type.meta]} numberOfLines={1}>
            {t('components.native-chat.turnDiff.partial', 'Partial diff')}
          </Text>
        ) : null}
        <View style={open ? styles.open : undefined}>
          <ChevronRight size={14 * fontScale} color={colors.textMuted} strokeWidth={2} />
        </View>
      </Pressable>
      {open ? (
        <View style={styles.files}>
          {files.map((file) => (
            <FileRow key={file.path} file={file} fontScale={fontScale} />
          ))}
          {remaining > 0 ? (
            <Pressable
              accessibilityRole="button"
              style={({ pressed }) => [styles.file, pressed && pressedStyle]}
              onPress={() => setShowAll(true)}
            >
              <Text style={[styles.label, type.meta]}>
                {t('components.native-chat.turnDiff.showMoreFiles', 'Show {{count}} more', {
                  count: remaining
                })}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  rollup: {
    marginHorizontal: spacing.lg
  },
  // A 32 pt line inside a 44 pt target, like every other one-line row.
  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    ...turnLineHit
  },
  glyph: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    marginRight: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT - spacing.xsm
  },
  // The counts hold the row's right column, just before the chevron.
  counts: { marginLeft: 'auto' },
  // Opened files sit on the text column, under the row's words.
  files: { paddingLeft: TRANSCRIPT_TEXT_INDENT },
  file: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: TOOL_ROW_HEIGHT
  },
  path: { maxWidth: '65%', flexShrink: 1, color: colors.textPrimary },
  directory: { flex: 1, color: colors.textMuted },
  label: { flexShrink: 1, color: colors.textMuted },
  added: { color: colors.gitDecorationAdded, fontVariant: ['tabular-nums'] },
  removed: { color: colors.gitDecorationDeleted, fontVariant: ['tabular-nums'] },
  open: { transform: [{ rotate: '90deg' }] }
}))
