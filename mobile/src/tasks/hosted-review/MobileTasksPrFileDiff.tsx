import { type GitHubPrFileDiffLine, buildGitHubPrFileDiffPreview } from './github-pr-file-diff'
import { type ReactNode, useMemo } from 'react'
import {
  resolveMobileSyntaxLanguage,
  highlightMobileDiffLines
} from '../../files/session-documents/mobile-file-syntax'
import { Text, View } from 'react-native'
import { MobileSyntaxSegments } from '../../components/code-presentation/MobileSyntaxSegments'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { MAX_RENDERED_PR_DIFF_LINES } from '../task-list/mobile-tasks-options'
import type { GitHubPRFileContents } from '../mobile-tasks-provider-detail-types'
import { stylesSheet } from '../mobile-tasks-legacy-styles'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'

export function formatDiffLineNumber(value: number | undefined): string {
  return value === undefined ? '    ' : value.toString().padStart(4, ' ')
}

export function diffLinePrefix(kind: GitHubPrFileDiffLine['kind']): string {
  if (kind === 'added') {
    return '+'
  }
  if (kind === 'removed') {
    return '-'
  }
  return ' '
}

export function GitHubPrFileDiff({
  filePath,
  contents,
  commentDrafts,
  disabled,
  onCommentDraftChange,
  onSubmitComment
}: {
  filePath: string
  contents: GitHubPRFileContents
  commentDrafts: Record<string, string>
  disabled: boolean
  onCommentDraftChange: (key: string, value: string) => void
  onSubmitComment: (line: number) => void
}): ReactNode {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const diffPreview = useMemo(
    () =>
      buildGitHubPrFileDiffPreview(
        contents.original,
        contents.modified,
        MAX_RENDERED_PR_DIFF_LINES
      ),
    [contents.modified, contents.original]
  )
  const syntaxLanguage = useMemo(() => resolveMobileSyntaxLanguage(filePath), [filePath])
  const visibleDiffLines = useMemo(
    () => highlightMobileDiffLines(diffPreview.lines, syntaxLanguage),
    [diffPreview.lines, syntaxLanguage]
  )
  // GitHub counts lines by LF only, so a file without LF accepts comments on line 1 only.
  const lastCommentLine = contents.modified?.includes('\n') ? Number.POSITIVE_INFINITY : 1
  const hiddenDiffLineCount = Math.max(0, diffPreview.totalLineCount - visibleDiffLines.length)

  if (diffPreview.totalLineCount === 0) {
    return (
      <Text style={styles.detailMuted}>
        {t('tasks.prFileDiff.noTextChanges', 'No text changes found.')}
      </Text>
    )
  }

  return (
    <View style={styles.fileDiff}>
      {hiddenDiffLineCount > 0 ? (
        <Text style={styles.detailMuted}>
          {t(
            'tasks.prFileDiff.showingDiffLines',
            'Showing first {{limit}} of {{total}} diff lines.',
            {
              limit: MAX_RENDERED_PR_DIFF_LINES,
              total: diffPreview.totalLineCount
            }
          )}
        </Text>
      ) : null}
      {visibleDiffLines.map((line) => {
        const commentLine =
          line.newLineNumber !== undefined && line.newLineNumber <= lastCommentLine
            ? line.newLineNumber
            : undefined
        const draftKey = commentLine === undefined ? '' : `${filePath}:${commentLine}`
        return (
          <View
            key={line.key}
            style={[
              styles.diffLineBlock,
              line.kind === 'added'
                ? styles.diffLineAdded
                : line.kind === 'removed'
                  ? styles.diffLineRemoved
                  : null
            ]}
          >
            <View style={styles.diffCodeRow}>
              <Text style={styles.diffLineNumbers}>
                {formatDiffLineNumber(line.oldLineNumber)}{' '}
                {formatDiffLineNumber(line.newLineNumber)}
              </Text>
              <Text
                style={[
                  styles.codeLine,
                  line.kind === 'added'
                    ? styles.diffCodeAdded
                    : line.kind === 'removed'
                      ? styles.diffCodeRemoved
                      : null
                ]}
              >
                <Text>{diffLinePrefix(line.kind)} </Text>
                <MobileSyntaxSegments segments={line.segments} />
                {line.text ? null : ' '}
              </Text>
            </View>
            {line.noFinalNewline ? (
              <Text style={styles.detailMuted}>
                {t('sourceControl.diff.noFinalNewline', 'No newline at end of file')}
              </Text>
            ) : null}
            {commentLine !== undefined ? (
              <MessageBox
                style={styles.stackedInput}
                value={commentDrafts[draftKey] ?? ''}
                onChangeText={(next) => onCommentDraftChange(draftKey, next)}
                placeholder={t('tasks.prFileDiff.commentPlaceholder', 'Add review comment')}
                onSend={() => onSubmitComment(commentLine)}
                canSend={!disabled && !!(commentDrafts[draftKey] ?? '').trim()}
                sendAccessibilityLabel={t(
                  'tasks.prFileDiff.commentOnLine',
                  'Comment on line {{line}}',
                  {
                    line: commentLine
                  }
                )}
              />
            ) : null}
          </View>
        )
      })}
    </View>
  )
}
