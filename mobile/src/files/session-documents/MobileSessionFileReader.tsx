import { MobileFileMediaPreview, type MobilePreviewImage } from '../media/MobileFileMediaPreview'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { FlatList, View, Text, Pressable, Platform, type ListRenderItem } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MessageSquare, Send } from 'lucide-react-native'
import {
  buildPlainMobileDiffSyntaxLines,
  highlightMobileDiffLines,
  resolveMobileSyntaxLanguage
} from './mobile-file-syntax'
import { MobileHtmlPreview } from '../preview/documents/MobileHtmlPreview'
import { MobileFilePreviewShareStatus } from '../preview/MobileFilePreviewShareStatus'
import { MobileFilePreviewSourceText } from '../preview/MobileFilePreviewSourceText'
import { useMobileFilePreviewShare } from '../preview/use-mobile-file-preview-share'
import { MobilePanZoomImage } from '../media/presentation/MobilePanZoomImage'
import { MobileSvgPreview } from '../preview/documents/MobileSvgPreview'
import {
  MobilePreviewSourceTabs,
  type MobilePreviewMode
} from '../preview/documents/MobilePreviewSourceTabs'
import { pressedStyle } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileCopyResult } from '../../platform/clipboard/use-mobile-copy-feedback'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { stylesSheet } from '../../session/mobile-session-styles'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type {
  DiffCommentActions,
  DiffSyntaxState,
  RenderableDiffLine
} from '../../source-control/review/review-notes/mobile-review-comment-state'
import type { FileDocState } from './session-document-state'
import { useDiffLineColours } from './use-diff-line-colours'
import {
  DIFF_ROW_HEIGHT,
  DiffLineRow
} from '../../source-control/review/review-notes/MobileSessionDiffLineRow'
import { useSessionDiffNote } from '../../source-control/review/review-notes/use-session-diff-note'
import { mobileDiffLineMoves } from '../../source-control/review/diff-state/mobile-diff-line-changes'
import { DiffReadingPlace } from '../../source-control/review/diff-screen/DiffReadingPlace'
import { sendableMobileDiffComments } from '../../source-control/review/review-notes/mobile-diff-comments'
import { CopyIcon } from '../../components/code-presentation/CopyIcon'
import { MobileLoadErrorState, MobileStateView } from '../../components/feedback/MobileStateView'
import { useDurableDraftField } from '../../drafts/durable-draft-fields'
import { useThemedStyles } from '../../theme/themed-styles'
import { LoadedContent } from '../../components/motion/LoadedContent'
import { ListOverKeyboard } from '../../components/motion/ListOverKeyboard'

type FileReaderProps = {
  onPreviewImage?: (preview: MobilePreviewImage | null) => void
  doc: FileDocState | undefined
  client?: MobileFilePreviewRpcSender | null
  worktreeId?: string
  title: string
  relativePath: string
  documentId?: string
  language?: string
  diffCommentActions?: DiffCommentActions
  // Where an unsaved note waits through leaving the file and the app being killed.
  noteDraftKey?: string
  /** The session's keyboard lift, which leaves out the safe area under the content. */
  keyboardLift: number
}

type DiffLineRowItem = { kind: 'line'; key: string; line: RenderableDiffLine; lineIndex: number }

const NO_LINES: RenderableDiffLine[] = []
const NO_ROWS: DiffLineRowItem[] = []
const diffRowKey = (row: DiffLineRowItem) => row.key

export function FileReader(props: FileReaderProps) {
  return (
    <FileReaderDocument key={JSON.stringify([props.documentId, props.relativePath])} {...props} />
  )
}

function FileReaderDocument({
  doc,
  onPreviewImage,
  client = null,
  worktreeId,
  title,
  relativePath,
  documentId,
  language,
  diffCommentActions,
  noteDraftKey,
  keyboardLift
}: FileReaderProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const share = useMobileFilePreviewShare(
    documentId ?? null,
    worktreeId,
    title,
    doc?.status === 'error' ? (doc.sharePath ?? '') : ''
  )
  const { runCopy, copiedKey, copiedLabel, copyAnnouncement } = useMobileCopyResult(
    t('session.useDiffComments.notesCopied', 'Notes copied')
  )
  const diffLanguage = useMemo(
    () =>
      doc?.status === 'ready' && doc.kind === 'diff'
        ? resolveMobileSyntaxLanguage(relativePath || title, language)
        : null,
    [doc, language, relativePath, title]
  )
  const [diffSyntax, setDiffSyntax] = useState<DiffSyntaxState | null>(null)
  const [previewMode, setPreviewMode] = useState<MobilePreviewMode>('preview')
  const [keptNote, setKeptNote] = useDurableDraftField(noteDraftKey ?? null, 'note')
  const [localNote, setLocalNote] = useState('')
  const [commentDraft, setCommentDraft] = noteDraftKey
    ? [keptNote, setKeptNote]
    : [localNote, setLocalNote]
  const plainDiffLines = useMemo(
    () =>
      doc?.status === 'ready' && doc.kind === 'diff'
        ? buildPlainMobileDiffSyntaxLines(doc.lines)
        : [],
    [doc]
  )
  // The coloured lines of the read before stay until the next ones have theirs, so an edit does not flash.
  const colouredLines = diffSyntax?.language === diffLanguage ? diffSyntax.lines : null
  const { lines, noteId, noteLine, lineGone, startNote, closeNote, saveNote } = useSessionDiffNote({
    actions: diffCommentActions,
    filePath: relativePath,
    latest: doc?.status === 'ready' && doc.kind === 'diff' ? doc.lines : null,
    drawn: colouredLines ?? plainDiffLines,
    draft: commentDraft,
    // Only the saved text; a note typed since in a reopened reader stays.
    onSaved: (body) => setCommentDraft((current) => (current === body ? '' : current))
  })
  const diffRows = useMemo(
    () =>
      lines.map((line, lineIndex) => ({
        kind: 'line' as const,
        key: `line:${lineIndex}`,
        line,
        lineIndex
      })),
    [lines]
  )
  const { colourOf, onViewableItemsChanged } = useDiffLineColours(
    diffLanguage ?? 'plaintext',
    colouredLines ? lines : NO_LINES,
    colouredLines ? diffRows : NO_ROWS
  )
  const diffListRef = useRef<FlatList<DiffLineRowItem>>(null)
  const diffCommentsForFile = useMemo(
    () =>
      diffCommentActions?.comments.filter(
        (comment) => comment.filePath === relativePath && comment.source !== 'markdown'
      ) ?? [],
    [diffCommentActions?.comments, relativePath]
  )
  const diffCommentsByLine = useMemo(() => {
    const map = new Map<number, DiffComment[]>()
    for (const comment of diffCommentsForFile) {
      // The open note stays under its line while it saves, wherever the edited file has that line now.
      const line = comment.id === noteId && noteLine !== null ? noteLine : comment.lineNumber
      const list = map.get(line) ?? []
      list.push(comment)
      map.set(line, list)
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.createdAt - b.createdAt)
    }
    return map
  }, [diffCommentsForFile, noteId, noteLine])

  // The draft follows the reader to another line and survives Cancel; only a saved note clears it.
  const renderDiffLine: ListRenderItem<DiffLineRowItem> = useCallback(
    ({ item: { line: item }, index }) => (
      <DiffLineRow
        line={colourOf(index) ?? item}
        title={title}
        index={index}
        comments={
          item.newLineNumber !== undefined ? (diffCommentsByLine.get(item.newLineNumber) ?? []) : []
        }
        activeCommentLine={noteLine}
        activeLineGone={lineGone}
        commentDraft={commentDraft}
        commentsBusy={diffCommentActions?.busy === true}
        onStartComment={startNote}
        onCancelComment={closeNote}
        onDraftChange={setCommentDraft}
        onSubmitComment={saveNote}
        onDeleteComment={(commentId) => {
          if (diffCommentActions) {
            void diffCommentActions.onDelete(commentId)
          }
        }}
      />
    ),
    [
      colourOf,
      commentDraft,
      diffCommentActions,
      closeNote,
      diffCommentsByLine,
      lineGone,
      noteLine,
      saveNote,
      startNote,
      title
    ]
  )

  useEffect(() => {
    if (doc?.status !== 'ready' || doc.kind !== 'diff' || !diffLanguage) {
      return undefined
    }

    // Defer highlighting one tick so large diffs appear as plain text immediately.
    const timer = setTimeout(() => {
      setDiffSyntax({
        language: diffLanguage,
        lines: highlightMobileDiffLines(doc.lines, diffLanguage)
      })
    }, 0)

    return () => clearTimeout(timer)
  }, [diffLanguage, doc])

  if (!doc || doc.status === 'loading') {
    return <MobileStateView loading title={t('session.fileReader.loading', 'Loading file…')} />
  }
  if (doc.status === 'error') {
    return (
      <View style={styles.markdownEditor}>
        {share ? <MobileFilePreviewShareStatus {...share} /> : null}
        <MobileLoadErrorState
          error={doc.message}
          action={
            share && !share.busy && !share.failure
              ? { label: t('files.fileExplorerRowActions.share', 'Share'), onPress: share.onPress }
              : null
          }
        />
      </View>
    )
  }

  if (doc.kind === 'diff') {
    const count = diffCommentActions?.comments.length ?? 0
    const unsentCommentCount = diffCommentActions
      ? sendableMobileDiffComments(
          diffCommentActions.comments,
          diffCommentActions.sendingCommentIds
        ).length
      : 0
    const commentsBusy = diffCommentActions?.busy === true
    const canCopyNotes = count > 0 && !commentsBusy
    const copied = copiedKey === relativePath
    const canSendNotes = unsentCommentCount > 0 && !commentsBusy
    return (
      <LoadedContent style={styles.markdownEditor}>
        {diffCommentActions ? (
          <View style={styles.diffNotesToolbar}>
            {copyAnnouncement}
            <View style={styles.diffNotesTitleRow}>
              <MessageSquare size={14} color={colors.textSecondary} strokeWidth={2.2} />
              <Text style={styles.diffNotesTitle}>
                {count === 0
                  ? t('session.fileReader.noReviewNotes', 'No review notes')
                  : count === 1
                    ? t('session.fileReader.reviewNotes_one', '{{count}} review note', { count })
                    : t('session.fileReader.reviewNotes_other', '{{count}} review notes', {
                        count
                      })}
              </Text>
            </View>
            <View style={styles.diffNotesActions}>
              <Pressable
                style={({ pressed }) => [
                  styles.diffNotesActionButton,
                  !canCopyNotes && styles.diffCommentButtonDisabled,
                  pressed && pressedStyle
                ]}
                disabled={!canCopyNotes}
                onPress={() => void runCopy(relativePath, diffCommentActions.onCopyAll)}
                accessibilityRole="button"
                accessibilityLabel={t('session.fileReader.copyReviewNotes', 'Copy review notes')}
              >
                <CopyIcon
                  copied={copied}
                  size={13}
                  color={colors.textSecondary}
                  strokeWidth={2.2}
                />
                <Text style={styles.diffNotesActionText}>
                  {copied ? copiedLabel : t('common.copy', 'Copy')}
                </Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [
                  styles.diffNotesActionButton,
                  !canSendNotes && styles.diffCommentButtonDisabled,
                  pressed && pressedStyle
                ]}
                disabled={!canSendNotes}
                onPress={diffCommentActions.onSendAll}
                accessibilityRole="button"
                accessibilityLabel={t(
                  'session.fileReader.sendReviewNotes',
                  'Send review notes to AI'
                )}
              >
                <Send size={13} color={colors.textSecondary} strokeWidth={2.2} />
                <Text style={styles.diffNotesActionText}>
                  {t('session.fileReader.send', 'Send')}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}
        <ListOverKeyboard
          pad={keyboardLift > 0 ? keyboardLift + insets.bottom : 0}
          style={styles.filePreviewScroll}
        >
          <FlatList
            ref={diffListRef}
            data={diffRows}
            onViewableItemsChanged={onViewableItemsChanged}
            style={styles.filePreviewScroll}
            contentContainerStyle={styles.filePreviewContent}
            keyExtractor={diffRowKey}
            renderItem={renderDiffLine}
            initialNumToRender={32}
            maxToRenderPerBatch={48}
            windowSize={7}
            removeClippedSubviews={Platform.OS !== 'web'}
            keyboardShouldPersistTaps="handled"
          />
        </ListOverKeyboard>
        <DiffReadingPlace
          list={diffListRef}
          lines={lines}
          rows={diffRows}
          lineHeight={DIFF_ROW_HEIGHT}
          movesOf={mobileDiffLineMoves}
        />
      </LoadedContent>
    )
  }

  if (doc.kind === 'media') {
    return (
      <MobileFileMediaPreview
        key={doc.refreshSeq}
        media={doc.media}
        client={client}
        title={title}
        onPreviewImage={onPreviewImage}
      />
    )
  }
  if (doc.kind === 'image') {
    return (
      <LoadedContent style={styles.imagePreviewContainer}>
        <MobilePanZoomImage
          uri={doc.dataUri}
          label={t('session.fileReader.imageLabel', '{{title}} image', { title })}
        />
      </LoadedContent>
    )
  }

  const renderSourceText = (
    content: string,
    options?: { truncated?: boolean; byteLength?: number }
  ) => (
    <View style={styles.markdownEditor}>
      <MobileFilePreviewSourceText
        relativePath={relativePath || title}
        language={language}
        content={content}
        truncated={options?.truncated}
        byteLength={options?.byteLength}
        accessibilityLabel={t('session.fileReader.previewLabel', '{{title}} preview', { title })}
      />
    </View>
  )

  if (doc.kind === 'html') {
    return (
      <LoadedContent style={styles.markdownEditor}>
        <MobilePreviewSourceTabs
          mode={previewMode}
          onModeChange={setPreviewMode}
          previewLabel={t('components.htmlPreview.previewRenderedHtml', 'Preview rendered HTML')}
          sourceLabel={t('components.htmlPreview.viewHtmlSource', 'View HTML source')}
        />
        <MobileHtmlPreview
          html={doc.content}
          mode={previewMode}
          renderSource={() => renderSourceText(doc.content)}
        />
      </LoadedContent>
    )
  }

  if (doc.kind === 'svg' && !doc.truncated) {
    return (
      <LoadedContent style={styles.markdownEditor}>
        <MobilePreviewSourceTabs
          mode={previewMode}
          onModeChange={setPreviewMode}
          previewLabel={t('components.svgPreview.previewDrawing', 'Preview drawing')}
          sourceLabel={t('components.svgPreview.viewSource', 'View SVG source')}
        />
        <MobileSvgPreview
          markup={doc.content}
          title={title}
          mode={previewMode}
          renderSource={() => renderSourceText(doc.content)}
        />
      </LoadedContent>
    )
  }

  return renderSourceText(doc.content, {
    truncated: doc.truncated,
    byteLength: doc.byteLength
  })
}
