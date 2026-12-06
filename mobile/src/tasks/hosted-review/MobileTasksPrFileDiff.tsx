import { type GitHubPrFileDiffLine, buildGitHubPrFileDiffPreview } from './github-pr-file-diff'
import { type ReactNode, useMemo } from 'react'
import {
  resolveMobileSyntaxLanguage,
  highlightMobileDiffLines
} from '../../files/session-documents/mobile-file-syntax'
import { View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileSyntaxSegments } from '../../components/code-presentation/MobileSyntaxSegments'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { MAX_RENDERED_PR_DIFF_LINES } from '../task-list/mobile-tasks-options'
import type { GitHubPRFileContents } from '../mobile-tasks-provider-detail-types'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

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
  // Diff colours are domain colours, shared with the other diff views.
  const colors = useMobileColors()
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
  const hiddenDiffLineCount = Math.max(0, diffPreview.totalLineCount - visibleDiffLines.length)

  if (diffPreview.totalLineCount === 0) {
    return (
      <Text variant="subhead" tone="muted">
        {t('tasks.prFileDiff.noTextChanges', 'No text changes found.')}
      </Text>
    )
  }

  return (
    <View className="overflow-hidden rounded-md bg-card">
      {hiddenDiffLineCount > 0 ? (
        <Text variant="subhead" tone="muted" className="px-2 py-1">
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
        const commentLine = line.kind === 'removed' ? undefined : line.newLineNumber
        const draftKey = commentLine === undefined ? '' : `${filePath}:${commentLine}`
        return (
          <View
            key={line.key}
            className="gap-1 border-t-[0.5px] border-l-2 border-t-separator px-1 py-1"
            style={{
              borderLeftColor:
                line.kind === 'added'
                  ? colors.diffAddedSign
                  : line.kind === 'removed'
                    ? colors.diffDeletedSign
                    : 'transparent'
            }}
          >
            <View className="flex-row items-start gap-1">
              <Text
                variant="mono"
                className="w-[76px] shrink-0"
                tone="inherit"
                style={{ color: colors.diffLineNumber }}
              >
                {formatDiffLineNumber(line.oldLineNumber)}{' '}
                {formatDiffLineNumber(line.newLineNumber)}
              </Text>
              <Text
                variant="mono"
                tone={line.kind === 'context' ? 'muted' : 'inherit'}
                className="flex-1"
                style={
                  line.kind === 'added'
                    ? { color: colors.diffAddedSign }
                    : line.kind === 'removed'
                      ? { color: colors.diffDeletedSign }
                      : undefined
                }
              >
                <Text>{diffLinePrefix(line.kind)} </Text>
                <MobileSyntaxSegments segments={line.segments} />
                {line.text ? null : ' '}
              </Text>
            </View>
            {commentLine !== undefined ? (
              <MessageBox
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
