import { useMemo } from 'react'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import { ChevronRight, FileMinus2, FilePen, FilePlus2 } from 'lucide-react-native'
import { nativeChatEditFilePatchText } from '../../../../../../src/shared/native-chat/tools/native-chat-edit-cards'
import {
  nativeChatEditFileBaseName,
  nativeChatEditGutterChars,
  unifiedLineNumber,
  type NativeChatEditFile,
  type NativeChatEditLine
} from '../../../../../../src/shared/native-chat/tools/native-chat-edit-model'
import { nativeChatToolRowVerbCopy } from './native-chat-tool-row-verb-copy'
import { nativeChatDiffCardCopy } from '../../../../source-control/review/review-notes/native-chat-diff-card-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileSourceCopyButton } from '../../../../components/code-presentation/MobileSourceCopyButton'
import { pressedStyle, radii, spacing } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileNativeChatOpenedDetail } from '../../visual/mobile-native-chat-opened-detail'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import {
  diffGutterWidth,
  TOOL_GLYPH_SIZE,
  toolStylesSheet,
  toolType
} from './mobile-native-chat-tool-styles'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileSyntaxSegments } from '../../../../components/code-presentation/MobileSyntaxSegments'
import {
  highlightMobileDiffLines,
  resolveMobileSyntaxLanguage
} from '../../../../files/session-documents/mobile-file-syntax'
import {
  markChangedWords,
  mobileDiffWordRanges,
  type MobileDiffSegment
} from './mobile-native-chat-diff-words'

function VerbIcon({ kind, size }: { kind: NativeChatEditFile['changeKind']; size: number }) {
  const colors = useMobileColors()
  const Icon = kind === 'added' ? FilePlus2 : kind === 'deleted' ? FileMinus2 : FilePen
  return <Icon size={size} color={colors.textMuted} strokeWidth={2} />
}

function DiffRow({
  line,
  segments,
  gutterChars,
  type,
  clearsCopy
}: {
  line: NativeChatEditLine
  segments: MobileDiffSegment[]
  gutterChars: number
  type: ReturnType<typeof toolType>['code']
  /** A top row wraps short of the copy button in the card's corner. */
  clearsCopy: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(toolStylesSheet)
  const t = useMobileTranslation()
  if (line.kind === 'gap') {
    return (
      <Text style={[styles.diffGap, type]} accessibilityLabel={nativeChatDiffCardCopy(t).diffGap}>
        ⋯
      </Text>
    )
  }
  return (
    <View
      style={[
        styles.diffRow,
        line.kind === 'add' && styles.diffAddGround,
        line.kind === 'del' && styles.diffDelGround
      ]}
    >
      {gutterChars > 0 ? (
        <Text
          style={[
            styles.codeText,
            styles.diffGutter,
            type,
            { width: diffGutterWidth(gutterChars, type.fontSize) },
            line.kind === 'add' && styles.diffAddGutter,
            line.kind === 'del' && styles.diffDelGutter
          ]}
        >
          {unifiedLineNumber(line) ?? ''}
        </Text>
      ) : null}
      <Text
        style={[
          styles.codeText,
          styles.diffSign,
          type,
          line.kind === 'add' && styles.diffAddText,
          line.kind === 'del' && styles.diffDelText
        ]}
      >
        {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
      </Text>
      <Text style={[styles.codeText, styles.diffText, type, clearsCopy && COPY_CLEARANCE]}>
        {segments.length === 1 && segments[0]!.kind === 'plain' && !segments[0]!.changed ? (
          line.text
        ) : (
          <MobileSyntaxSegments
            segments={segments}
            changedStyle={line.kind === 'add' ? styles.diffAddWord : styles.diffDelWord}
          />
        )}
      </Text>
    </View>
  )
}

// The copy button's 24 pt and its 4 pt inset, plus a gap: the top rows' text stops short of it.
const COPY_CLEARANCE = { paddingRight: 24 + spacing.xs * 2 }

// Rendered runs per card; past it a row draws as one plain run.
const MAX_DIFF_RUNS = 4_000

/** Each row's syntax colors and changed words; the highlighter breaks at gaps and budgets the whole card. */
function diffRowSegments(file: NativeChatEditFile): MobileDiffSegment[][] {
  const words = mobileDiffWordRanges(file.lines)
  let runBudget = MAX_DIFF_RUNS
  return highlightMobileDiffLines(file.lines, resolveMobileSyntaxLanguage(file.path)).map(
    (line, index) => {
      const marked = markChangedWords(line.segments, words.get(index))
      // Each run past the first is another text element.
      const cost = marked.length > 1 ? marked.length : 0
      if (cost > runBudget) {
        return [{ text: line.text, kind: 'plain', changed: false }]
      }
      runBudget -= cost
      return marked
    }
  )
}

// Mount rows only when expanded so collapsed cards avoid diff work.
function DiffCardRows({
  file,
  fontScale,
  disclosureKey,
  rootIdentity,
  flush
}: {
  file: NativeChatEditFile
  fontScale: number
  disclosureKey?: string
  rootIdentity?: string
  flush: boolean
}) {
  const styles = useThemedStyles(toolStylesSheet)
  const frame = useThemedStyles(frameStylesSheet)
  const onLayout = useMobileNativeChatOpenedDetail()
  const type = toolType(fontScale).code
  const gutterChars = nativeChatEditGutterChars(file)
  const rowSegments = useMemo(() => diffRowSegments(file), [file])
  const seen = new Map<string, number>()
  return (
    <MobileNativeChatOwnedScrollView
      rootIdentity={rootIdentity ?? `diff:${file.path}`}
      positionKey={disclosureKey ?? `diff:${file.path}`}
      style={[styles.codeBox, styles.diffBody, flush && frame.diffBodyFlush]}
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
      onLayout={onLayout}
    >
      {file.lines.map((line, index) => {
        const signature = `${line.kind}:${line.oldLineNumber}:${line.newLineNumber}:${line.text}`
        const occurrence = seen.get(signature) ?? 0
        seen.set(signature, occurrence + 1)
        return (
          <DiffRow
            key={`${signature}:${occurrence}`}
            line={line}
            segments={rowSegments[index]!}
            gutterChars={gutterChars}
            type={type}
            clearsCopy={index < 2}
          />
        )
      })}
    </MobileNativeChatOwnedScrollView>
  )
}

export function MobileNativeChatDiffCard({
  file,
  fontScale,
  disclosureKey,
  rootIdentity,
  initialOpen = false
}: {
  file: NativeChatEditFile
  fontScale: number
  disclosureKey?: string
  rootIdentity?: string
  initialOpen?: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(toolStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const copy = nativeChatDiffCardCopy(t)
  const verbs = nativeChatToolRowVerbCopy(t)
  const [expanded, setExpanded] = useMobileNativeChatDisclosure(disclosureKey, initialOpen)
  const hasBody = file.lines.length > 0
  const type = toolType(fontScale)
  const iconSize = TOOL_GLYPH_SIZE * fontScale
  const chatOpenFile = useMobileNativeChatOpenFile()
  const openFile = file.changeKind === 'deleted' ? undefined : chatOpenFile
  return (
    <View>
      <View style={styles.cardHeader}>
        <Pressable
          style={({ pressed }) => [styles.line, styles.cardToggle, pressed && pressedStyle]}
          onPress={() => hasBody && setExpanded(!expanded)}
          disabled={!hasBody}
          accessibilityRole="button"
          accessibilityState={hasBody ? { expanded } : undefined}
        >
          <View style={styles.iconSlot}>
            <VerbIcon kind={file.changeKind} size={iconSize} />
          </View>
          <Text style={[styles.lineWord, type.row]}>{verbs[file.changeKind]}</Text>
          {file.oldPath ? (
            <>
              <Text
                style={[styles.lineWord, styles.shrinkable, styles.struck, type.row]}
                numberOfLines={1}
                accessibilityLabel={file.oldPath}
              >
                {nativeChatEditFileBaseName(file.oldPath)}
              </Text>
              <Text style={[styles.lineWord, type.row]}>→</Text>
            </>
          ) : null}
          <Text
            style={[styles.lineTarget, type.row, openFile && styles.lineLink]}
            numberOfLines={1}
            onPress={openFile ? () => openFile(file.path) : undefined}
            suppressHighlighting={!openFile}
            accessibilityRole={openFile ? 'link' : undefined}
          >
            {nativeChatEditFileBaseName(file.path)}
          </Text>
          {/* The counts hold the right column every row's value sits in. */}
          <Text style={[styles.lineMeta, styles.counts, chatMetaType(fontScale)]}>
            {file.added > 0 ? <Text style={styles.countAdded}>{`+${file.added}`}</Text> : null}
            {file.added > 0 && file.removed > 0 ? ' ' : null}
            {file.removed > 0 ? (
              <Text style={styles.countRemoved}>{`−${file.removed}`}</Text>
            ) : null}
          </Text>
          {file.truncated ? (
            <Text style={[styles.lineMeta, type.meta]}>{copy.diffTruncated}</Text>
          ) : null}
          {hasBody ? (
            <View style={expanded ? styles.caretOpen : undefined}>
              <ChevronRight size={14 * fontScale} color={colors.textMuted} strokeWidth={2} />
            </View>
          ) : null}
        </Pressable>
      </View>
      {hasBody && expanded ? (
        <MobileNativeChatDiffBody
          file={file}
          fontScale={fontScale}
          disclosureKey={disclosureKey}
          rootIdentity={rootIdentity}
        />
      ) : null}
    </View>
  )
}

/** A file's diff lines with their copy button. `flush` sets them edge to edge in a card that already
 *  names the file; otherwise they sit boxed under the file's line. */
export function MobileNativeChatDiffBody({
  file,
  fontScale,
  disclosureKey,
  rootIdentity,
  flush = false
}: {
  file: NativeChatEditFile
  fontScale: number
  disclosureKey?: string
  rootIdentity?: string
  flush?: boolean
}): React.JSX.Element {
  const frame = useThemedStyles(frameStylesSheet)
  const t = useMobileTranslation()
  const copyText = useMemo(() => nativeChatEditFilePatchText(file.lines), [file.lines])
  // Copy sits on the diff it copies, so opening the row never moves its counts or chevron.
  return (
    <View style={frame.diffFrame}>
      <DiffCardRows
        file={file}
        fontScale={fontScale}
        disclosureKey={disclosureKey}
        rootIdentity={rootIdentity}
        flush={flush}
      />
      <View style={frame.diffCopy}>
        <MobileSourceCopyButton
          text={copyText}
          accessibilityLabel={nativeChatDiffCardCopy(t).copyDiff}
        />
      </View>
    </View>
  )
}

const frameStylesSheet = themedStyleSheet((colors) => ({
  diffFrame: { position: 'relative' },
  // Inside a card that names the file: edge to edge, a hairline over it, no box of its own.
  diffBodyFlush: {
    marginLeft: 0,
    marginTop: 0,
    marginBottom: 0,
    borderRadius: 0,
    borderWidth: 0,
    borderTopWidth: StyleSheet.hairlineWidth
  },
  // Over the card's top-right corner, on the card's own fill so it never sits on a line's colour.
  diffCopy: {
    position: 'absolute',
    top: spacing.sm + spacing.xs,
    right: spacing.xs,
    borderRadius: radii.control,
    backgroundColor: colors.chatPanel
  }
}))
