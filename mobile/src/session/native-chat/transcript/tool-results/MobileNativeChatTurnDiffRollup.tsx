import { useRef, useState, type Ref } from 'react'
import { Pressable, StyleSheet, Text, View, type HostInstance } from 'react-native'
import { ChevronDown, ChevronRight, FileText } from 'lucide-react-native'
import {
  NATIVE_CHAT_TURN_DIFF_FILE_LIMIT,
  nativeChatTurnDiffEditFile,
  type NativeChatTurnDiff,
  type NativeChatTurnDiffFile
} from '../../../../../../src/shared/native-chat/tools/native-chat-turn-diffs'
import { MobileNativeChatDiffBody } from './MobileNativeChatDiffCard'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { isTextField } from '../../../../platform/keyboard/keyboard-persisting-taps'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { pressedStyle, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { toolType } from './mobile-native-chat-tool-styles'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import { nativeChatEditFileBaseName } from '../../../../../../src/shared/native-chat/tools/native-chat-edit-model'
import { visibleWithOverflow } from '../../../../../../src/shared/list-overflow'
import { AutoHeight } from '../../../../components/motion/AutoHeight'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'

/** "+4 −1" as every diff row says it: a real minus, no zero side, at the value column's caption size. */
function DiffCounts({
  added,
  removed,
  fontScale
}: {
  added: number
  removed: number
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Text style={chatMetaType(fontScale)}>
      {added > 0 ? <Text style={styles.added}>{`+${added}`}</Text> : null}
      {added > 0 && removed > 0 ? ' ' : null}
      {removed > 0 ? <Text style={styles.removed}>{`−${removed}`}</Text> : null}
    </Text>
  )
}

/** One changed file: its name, its folder and counts; a tap opens its diff edge to edge in the card. */
function FileRow({
  file,
  fontScale,
  t,
  ref
}: {
  file: NativeChatTurnDiffFile
  fontScale: number
  t: Translate
  ref?: Ref<HostInstance>
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const [open, setOpen] = useMobileNativeChatDisclosure(
    `turn-diff:${file.edits[0]?.target.messageId}:${file.path}`,
    false
  )
  // Restored files land open. A first tap still animates from zero, and closing keeps its frame.
  const [startCollapsed] = useState(!open)
  const [hasOpened, setHasOpened] = useState(open)
  if (open && !hasOpened) {
    setHasOpened(true)
  }
  const type = toolType(fontScale)
  const name = nativeChatEditFileBaseName(file.path)
  return (
    <View>
      <Pressable
        ref={ref}
        style={({ pressed }) => [styles.file, pressed && pressedStyle]}
        accessibilityRole="button"
        accessibilityLabel={[
          file.path,
          file.added > 0 ? `${t('chat.diffCard.linesAdded', 'Lines added')} ${file.added}` : null,
          file.removed > 0
            ? `${t('chat.diffCard.linesRemoved', 'Lines removed')} ${file.removed}`
            : null
        ]
          .filter(Boolean)
          .join(', ')}
        aria-expanded={open}
        onPress={() => setOpen(!open)}
      >
        <Text style={[styles.path, type.row]} numberOfLines={1}>
          {name}
        </Text>
        <Text style={[styles.directory, chatMetaType(fontScale)]} numberOfLines={1}>
          {file.path.slice(0, -name.length)}
        </Text>
        <DiffCounts added={file.added} removed={file.removed} fontScale={fontScale} />
        <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={90}>
          <ChevronRight size={14 * fontScale} color={colors.textMuted} strokeWidth={2} />
        </DisclosureChevron>
      </Pressable>
      {hasOpened ? (
        <AutoHeight open={open} startCollapsed={startCollapsed}>
          <FileBody file={file} fontScale={fontScale} />
        </AutoHeight>
      ) : null}
    </View>
  )
}

/** An opened file: its diffs edge to edge, then Open file. Its own component, so a closed row
 *  resolves no patch until it opens. */
function FileBody({
  file,
  fontScale
}: {
  file: NativeChatTurnDiffFile
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const openFile = useMobileNativeChatOpenFile()
  const patches = file.edits.map((edit) => ({
    key: `turn-diff-card:${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}`,
    patch: nativeChatTurnDiffEditFile(edit)
  }))
  return (
    <View>
      {patches.map(({ key, patch }) =>
        patch ? (
          <MobileNativeChatDiffBody
            key={key}
            file={patch}
            fontScale={fontScale}
            disclosureKey={key}
            rootIdentity={key}
            variant="flush"
          />
        ) : null
      )}
      {/* The turn's last word on the file: one deleted then recreated still opens. */}
      {openFile && !file.deleted ? (
        <Pressable
          style={({ pressed }) => [styles.file, styles.openFile, pressed && pressedStyle]}
          accessibilityRole="button"
          onPress={() => openFile(file.path)}
        >
          <FileText size={14 * fontScale} color={colors.textMuted} strokeWidth={2} />
          <Text style={[styles.note, toolType(fontScale).row]} numberOfLines={1}>
            {t('chat.toolSheet.openFile', 'Open file')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}

/** A turn's file changes as a card under the reply: "Changed 3 files +12 −4" over the files, which
 *  folds away on its own header and eases open and shut. */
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
  // Open until folded: the card is how a turn shows what it changed.
  const [open, setOpen] = useMobileNativeChatDisclosure(`turn-diff-open:${turnKey}`, true)
  const [showAll, setShowAll] = useMobileNativeChatDisclosure(`turn-diff-files:${turnKey}`, false)
  const collapsed = visibleWithOverflow(diff.files, NATIVE_CHAT_TURN_DIFF_FILE_LIMIT)
  const files = showAll ? diff.files : collapsed.visible
  const type = toolType(fontScale)
  const focusFirstRevealedRef = useRef(false)
  const focusFirstRevealed = (node: unknown) => {
    if (!node || !focusFirstRevealedRef.current) {
      return
    }
    // Disarm before the text-field check, or a later fold and reopen would take focus.
    focusFirstRevealedRef.current = false
    if (
      typeof document !== 'undefined' &&
      typeof HTMLElement !== 'undefined' &&
      node instanceof HTMLElement &&
      !isTextField(document.activeElement)
    ) {
      node.focus({ preventScroll: true })
    }
  }
  return (
    <View style={[styles.card, !inRow && styles.inset]}>
      <Pressable
        style={({ pressed }) => [styles.header, pressed && pressedStyle]}
        accessibilityRole="button"
        aria-expanded={open}
        onPress={() => setOpen(!open)}
      >
        <Text style={[styles.title, type.row]} numberOfLines={1}>
          {t('components.native-chat.turnDiff.changed', 'Changed {{count}} files', {
            count: diff.files.length,
            defaultValue_one: 'Changed {{count}} file'
          })}
        </Text>
        <DiffCounts added={diff.added} removed={diff.removed} fontScale={fontScale} />
        {diff.truncated ? (
          <Text style={[styles.note, chatMetaType(fontScale)]} numberOfLines={1}>
            {t('components.native-chat.turnDiff.partial', 'Partial diff')}
          </Text>
        ) : null}
        <View style={styles.headerEnd}>
          <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={180}>
            <ChevronDown size={16 * fontScale} color={colors.textMuted} strokeWidth={2} />
          </DisclosureChevron>
        </View>
      </Pressable>
      <AutoHeight open={open}>
        <View style={styles.files}>
          {files.map((file, index) => (
            <FileRow
              key={file.path}
              ref={index === NATIVE_CHAT_TURN_DIFF_FILE_LIMIT ? focusFirstRevealed : undefined}
              file={file}
              fontScale={fontScale}
              t={t}
            />
          ))}
          {collapsed.hiddenCount > 0 ? (
            <Pressable
              accessibilityRole="button"
              aria-expanded={showAll}
              style={({ pressed }) => [styles.file, pressed && pressedStyle]}
              onPress={() => {
                focusFirstRevealedRef.current = !showAll
                setShowAll(!showAll)
              }}
            >
              <Text style={[styles.note, chatMetaType(fontScale)]}>
                {showAll
                  ? t('components.native-chat.turnDiff.showLess', 'Show less')
                  : t('components.native-chat.turnDiff.showMoreFiles', 'Show {{count}} more', {
                      count: collapsed.hiddenCount
                    })}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </AutoHeight>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // A plain edge and no fill: the card holds the files without adding another grey slab.
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.surface,
    overflow: 'hidden'
  },
  inset: { marginHorizontal: spacing.lg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.md
  },
  title: { flexShrink: 1, fontWeight: '500', color: colors.chatForegroundStrong },
  headerEnd: { marginLeft: 'auto' },
  note: { flexShrink: 1, color: colors.textMuted },
  files: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
    paddingVertical: spacing.xs
  },
  file: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 40,
    paddingHorizontal: spacing.md
  },
  path: { maxWidth: '60%', flexShrink: 1, color: colors.chatForegroundStrong },
  // Under the diff, a hairline from it, like the file rows' own edge.
  openFile: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle
  },
  directory: { flex: 1, color: colors.textMuted },
  added: { color: colors.gitDecorationAdded, fontVariant: ['tabular-nums'] },
  removed: { color: colors.gitDecorationDeleted, fontVariant: ['tabular-nums'] }
}))
