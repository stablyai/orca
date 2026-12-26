import { useContext, useMemo, useState } from 'react'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { MobileNativeChatToolLineSheet } from './MobileNativeChatToolLineSheet'
import { FileMinus2, FilePen, FilePlus2 } from 'lucide-react-native'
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
  variant
}: {
  file: NativeChatEditFile
  fontScale: number
  disclosureKey?: string
  rootIdentity?: string
  variant: 'flush' | 'sheet'
}) {
  const styles = useThemedStyles(toolStylesSheet)
  const frame = useThemedStyles(frameStylesSheet)
  // An inline diff grows the run around it; one in a sheet floats over it and reports nothing.
  const reportLayout = useMobileNativeChatOpenedDetail()
  const onLayout = variant === 'sheet' ? undefined : reportLayout
  const type = toolType(fontScale).code
  const gutterChars = nativeChatEditGutterChars(file)
  const rowSegments = useMemo(() => diffRowSegments(file), [file])
  const seen = new Map<string, number>()
  return (
    <MobileNativeChatOwnedScrollView
      rootIdentity={rootIdentity ?? `diff:${file.path}`}
      positionKey={disclosureKey ?? `diff:${file.path}`}
      style={[
        styles.codeBox,
        styles.diffBody,
        variant === 'flush' ? frame.diffBodyFlush : frame.diffBodySheet
      ]}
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

/** One edited file in a step list, as one sentence: "Edited spawn.ts". Its diff opens in a sheet
 *  with Copy diff and Open file, as every other step opens its detail. */
export function MobileNativeChatDiffCard({
  file,
  fontScale,
  disclosureKey,
  rootIdentity
}: {
  file: NativeChatEditFile
  fontScale: number
  disclosureKey?: string
  rootIdentity?: string
}): React.JSX.Element {
  const styles = useThemedStyles(toolStylesSheet)
  const t = useMobileTranslation()
  const copy = nativeChatDiffCardCopy(t)
  const verbs = nativeChatToolRowVerbCopy(t)
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const [sheet, setSheet] = useState<'closed' | 'open' | 'closing'>('closed')
  const hasBody = file.lines.length > 0
  const copyText = useMemo(() => nativeChatEditFilePatchText(file.lines), [file.lines])
  const chatOpenFile = useMobileNativeChatOpenFile()
  const openFile =
    file.changeKind === 'deleted' || !chatOpenFile ? undefined : () => chatOpenFile(file.path)
  const name = nativeChatEditFileBaseName(file.path)
  const sentence = [
    verbs[file.changeKind],
    file.oldPath ? `${nativeChatEditFileBaseName(file.oldPath)} →` : null,
    name
  ]
    .filter(Boolean)
    .join(' ')
  const counts = [
    file.added > 0 ? `+${file.added}` : null,
    file.removed > 0 ? `−${file.removed}` : null
  ]
    .filter(Boolean)
    .join(' ')
  const renamedFrom = file.oldPath
    ? t('sourceControl.fileRows.renamedFrom', 'from {{path}}', { path: file.oldPath })
    : null
  const folder = file.path.slice(0, -name.length).replace(/\/$/, '')
  return (
    <View>
      <Pressable
        style={({ pressed }) => [styles.line, pressed && pressedStyle]}
        onPress={hasBody ? () => setSheet('open') : openFile}
        disabled={!hasBody && !openFile}
        accessibilityRole="button"
        accessibilityLabel={[
          `${verbs[file.changeKind]} ${file.path}`,
          renamedFrom,
          file.added > 0 ? `${t('chat.diffCard.linesAdded', 'Lines added')} ${file.added}` : null,
          file.removed > 0
            ? `${t('chat.diffCard.linesRemoved', 'Lines removed')} ${file.removed}`
            : null,
          file.truncated || file.moreFiles ? copy.diffTruncated : null
        ]
          .filter(Boolean)
          .join(', ')}
      >
        <View style={styles.iconSlot}>
          <VerbIcon kind={file.changeKind} size={TOOL_GLYPH_SIZE * fontScale} />
        </View>
        <Text style={[styles.lineTarget, toolType(fontScale).row]} numberOfLines={1}>
          {sentence}
        </Text>
        {/* A bot's chat or room draws no changed-files card (showsTurnDiffs), so its edits keep their counts. */}
        {bot && counts ? (
          <View style={styles.lineTrailing}>
            <Text style={[styles.lineMeta, chatMetaType(fontScale)]}>
              {file.added > 0 ? <Text style={styles.countAdded}>{`+${file.added}`}</Text> : null}
              {file.added > 0 && file.removed > 0 ? ' ' : null}
              {file.removed > 0 ? (
                <Text style={styles.countRemoved}>{`−${file.removed}`}</Text>
              ) : null}
            </Text>
          </View>
        ) : null}
      </Pressable>
      {hasBody && sheet !== 'closed' ? (
        <MobileNativeChatToolLineSheet
          visible={sheet === 'open'}
          onClose={() => setSheet('closing')}
          onAfterClose={() => setSheet((current) => (current === 'closing' ? 'closed' : current))}
          title={sentence}
          // Counts first: a long absolute folder truncates without hiding them.
          subtitle={[counts, file.truncated || file.moreFiles ? copy.diffTruncated : null, folder]
            .filter(Boolean)
            .join(' · ')}
          status={null}
          duration={null}
          exitCode={undefined}
          command={null}
          output={copyText}
          openFile={openFile}
          copyOutputLabel={copy.copyDiff}
        >
          <MobileNativeChatDiffBody
            file={file}
            fontScale={fontScale}
            disclosureKey={disclosureKey}
            rootIdentity={rootIdentity}
            variant="sheet"
          />
        </MobileNativeChatToolLineSheet>
      ) : null}
    </View>
  )
}

/** A file's diff lines. `flush` sets them edge to edge in the changed-files card, with a copy button
 *  on them; `sheet` boxes them in a step's sheet, whose own Copy diff stands in for that button. */
export function MobileNativeChatDiffBody({
  file,
  fontScale,
  disclosureKey,
  rootIdentity,
  variant
}: {
  file: NativeChatEditFile
  fontScale: number
  disclosureKey?: string
  rootIdentity?: string
  variant: 'flush' | 'sheet'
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
        variant={variant}
      />
      {variant === 'flush' ? (
        <View style={frame.diffCopy}>
          <MobileSourceCopyButton
            text={copyText}
            accessibilityLabel={nativeChatDiffCardCopy(t).copyDiff}
          />
        </View>
      ) : null}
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
  // In a step's sheet: boxed on the drawer's edge, taller than the transcript would allow.
  diffBodySheet: {
    marginLeft: 0,
    marginTop: 0,
    marginBottom: 0,
    maxHeight: 420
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
