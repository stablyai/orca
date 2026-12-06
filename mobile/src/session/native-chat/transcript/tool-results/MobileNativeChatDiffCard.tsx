import { useMemo } from 'react'
import { StyleSheet } from 'react-native'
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
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileNativeChatOpenedDetail } from '../../visual/mobile-native-chat-opened-detail'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import {
  diffGutterWidth,
  TOOL_CODE_BOX_CLASS,
  TOOL_CODE_BOX_EDGE,
  TOOL_GLYPH_SIZE
} from './mobile-native-chat-tool-styles'
import {
  paperText,
  transcriptPressed,
  zoomedText
} from '../messages/mobile-native-chat-message-styles'
import { cn, Pressable, Text as Span, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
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

const TABULAR = { fontVariant: ['tabular-nums'] } as const
const CARET_OPEN = { transform: [{ rotate: '90deg' }] } as const
const HAIRLINE_ROWS = {
  borderTopWidth: StyleSheet.hairlineWidth,
  borderBottomWidth: StyleSheet.hairlineWidth
} as const
const DIFF_BODY = { maxHeight: 288, flexGrow: 0 } as const
const DIFF_BODY_CONTENT = { paddingVertical: 8 } as const

function VerbIcon({ kind, size }: { kind: NativeChatEditFile['changeKind']; size: number }) {
  const colors = useUiColors()
  const Icon = kind === 'added' ? FilePlus2 : kind === 'deleted' ? FileMinus2 : FilePen
  return <Icon size={size} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />
}

function DiffRow({
  line,
  segments,
  gutterChars,
  fontScale
}: {
  line: NativeChatEditLine
  segments: MobileDiffSegment[]
  gutterChars: number
  fontScale: number
}): React.JSX.Element {
  // Diff grounds and signs are domain colours.
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const zoom = zoomedText('mono', fontScale)
  if (line.kind === 'gap') {
    return (
      <Text
        variant="mono"
        tone="muted"
        className="border-separator text-center"
        style={[HAIRLINE_ROWS, zoom]}
        accessibilityLabel={nativeChatDiffCardCopy(t).diffGap}
      >
        ⋯
      </Text>
    )
  }
  const add = line.kind === 'add'
  const del = line.kind === 'del'
  return (
    <View
      className="flex-row items-start"
      style={
        add
          ? { backgroundColor: colors.diffAddedBg }
          : del
            ? { backgroundColor: colors.diffDeletedBg }
            : undefined
      }
    >
      {gutterChars > 0 ? (
        <Text
          variant="mono"
          tone="muted"
          className="shrink-0 pr-1.5 text-right"
          style={[
            TABULAR,
            zoom,
            { width: diffGutterWidth(gutterChars, paperText('mono', fontScale).fontSize) },
            add && { backgroundColor: colors.diffAddedGutter },
            del && { backgroundColor: colors.diffDeletedGutter }
          ]}
        >
          {unifiedLineNumber(line) ?? ''}
        </Text>
      ) : null}
      <Text
        variant="mono"
        className="w-4 shrink-0 text-center"
        style={[
          zoom,
          add && { color: colors.chatDiffAdded },
          del && { color: colors.chatDiffRemoved }
        ]}
      >
        {add ? '+' : del ? '-' : ' '}
      </Text>
      <Text variant="mono" className="min-w-0 flex-1 pr-2" style={zoom}>
        {segments.length === 1 && segments[0]!.kind === 'plain' && !segments[0]!.changed ? (
          line.text
        ) : (
          <MobileSyntaxSegments
            segments={segments}
            changedStyle={{
              backgroundColor: add ? colors.diffAddedGutter : colors.diffDeletedGutter
            }}
          />
        )}
      </Text>
    </View>
  )
}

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
  rootIdentity
}: {
  file: NativeChatEditFile
  fontScale: number
  disclosureKey?: string
  rootIdentity?: string
}) {
  const onLayout = useMobileNativeChatOpenedDetail()
  const gutterChars = nativeChatEditGutterChars(file)
  const rowSegments = useMemo(() => diffRowSegments(file), [file])
  const seen = new Map<string, number>()
  return (
    <View className={cn(TOOL_CODE_BOX_CLASS, 'my-1 ml-8')} style={TOOL_CODE_BOX_EDGE}>
      <MobileNativeChatOwnedScrollView
        rootIdentity={rootIdentity ?? `diff:${file.path}`}
        positionKey={disclosureKey ?? `diff:${file.path}`}
        style={DIFF_BODY}
        contentContainerStyle={DIFF_BODY_CONTENT}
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
              fontScale={fontScale}
            />
          )
        })}
      </MobileNativeChatOwnedScrollView>
    </View>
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
  const colors = useUiColors()
  const domain = useMobileColors()
  const t = useMobileTranslation()
  const copy = nativeChatDiffCardCopy(t)
  const verbs = nativeChatToolRowVerbCopy(t)
  const [expanded, setExpanded] = useMobileNativeChatDisclosure(disclosureKey, initialOpen)
  const hasBody = file.lines.length > 0
  const copyText = useMemo(() => nativeChatEditFilePatchText(file.lines), [file.lines])
  const zoom = zoomedText('footnote', fontScale)
  const iconSize = TOOL_GLYPH_SIZE * fontScale
  const chatOpenFile = useMobileNativeChatOpenFile()
  const openFile = file.changeKind === 'deleted' ? undefined : chatOpenFile
  return (
    <View>
      {/* An edit's line keeps the run's 32 pt rhythm. */}
      <View className="flex-row items-center gap-2">
        <Pressable
          className="min-h-8 min-w-0 flex-1 flex-row items-center gap-2"
          style={({ pressed }) => pressed && transcriptPressed}
          onPress={() => hasBody && setExpanded(!expanded)}
          disabled={!hasBody}
          accessibilityRole="button"
          accessibilityState={hasBody ? { expanded } : undefined}
        >
          <View className="w-6 items-center justify-center">
            <VerbIcon kind={file.changeKind} size={iconSize} />
          </View>
          <Text variant="footnote" tone="muted" className="shrink-0" style={zoom}>
            {verbs[file.changeKind]}
          </Text>
          {file.oldPath ? (
            <>
              <Text
                variant="footnote"
                tone="muted"
                className="shrink line-through"
                style={zoom}
                numberOfLines={1}
                accessibilityLabel={file.oldPath}
              >
                {nativeChatEditFileBaseName(file.oldPath)}
              </Text>
              <Text variant="footnote" tone="muted" className="shrink-0" style={zoom}>
                →
              </Text>
            </>
          ) : null}
          <Text
            variant="footnote"
            className={openFile ? 'shrink underline' : 'shrink'}
            style={zoom}
            numberOfLines={1}
            onPress={openFile ? () => openFile(file.path) : undefined}
            suppressHighlighting={!openFile}
            accessibilityRole={openFile ? 'link' : undefined}
          >
            {nativeChatEditFileBaseName(file.path)}
          </Text>
          <Text variant="footnote" tone="muted" style={[TABULAR, zoom]}>
            {file.added > 0 ? (
              <Span style={{ color: domain.gitDecorationAdded }}>{`+${file.added}`}</Span>
            ) : null}
            {file.added > 0 && file.removed > 0 ? ' ' : null}
            {file.removed > 0 ? (
              <Span style={{ color: domain.gitDecorationDeleted }}>{`-${file.removed}`}</Span>
            ) : null}
          </Text>
          {file.truncated ? (
            <Text variant="footnote" tone="muted" style={[TABULAR, zoom]}>
              {copy.diffTruncated}
            </Text>
          ) : null}
          {hasBody ? (
            <View style={expanded ? CARET_OPEN : undefined}>
              <ChevronRight
                size={16 * fontScale}
                color={colors.mutedForeground}
                strokeWidth={ICON_STROKE}
              />
            </View>
          ) : null}
        </Pressable>
        <MobileSourceCopyButton text={copyText} accessibilityLabel={copy.copyDiff} />
      </View>
      {hasBody && expanded ? (
        <DiffCardRows
          file={file}
          fontScale={fontScale}
          disclosureKey={disclosureKey}
          rootIdentity={rootIdentity}
        />
      ) : null}
    </View>
  )
}
