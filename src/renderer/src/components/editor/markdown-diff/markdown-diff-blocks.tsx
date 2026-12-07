import { memo } from 'react'
import type { Components } from 'react-markdown'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import { renderMarkdownPreviewTree } from '../markdown-preview/render-tree/markdown-preview-render-tree'
import { MARKDOWN_DIFF_MAX_BYTES } from './markdown-diff-mode'
import type {
  MarkdownDiffRenderedSide,
  MarkdownDiffRowKind,
  MarkdownFrontMatterDiff
} from './markdown-diff-model'

export const MarkdownDiffBlock = memo(function MarkdownDiffBlock({
  rowId,
  side,
  kind,
  block,
  components,
  active = false
}: {
  rowId: string
  side: 'original' | 'modified'
  kind: MarkdownDiffRowKind
  block: MarkdownDiffRenderedSide
  components: Components
  active?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const toneClass =
    kind === 'removed' || (kind === 'modified' && side === 'original')
      ? 'markdown-diff-block-removed'
      : kind === 'added' || (kind === 'modified' && side === 'modified')
        ? 'markdown-diff-block-added'
        : 'markdown-diff-block-unchanged'

  return (
    <div
      data-diff-row-id={rowId}
      data-diff-kind={kind}
      data-diff-side={side}
      data-diff-active={active || undefined}
      className={cn('markdown-diff-block', toneClass, active && 'markdown-diff-block-active')}
    >
      {block.oversized ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'editor.markdownDiff.oversizedBlock',
            'This block exceeds the preview complexity limit. Switch to source diff to inspect it.'
          )}
        </p>
      ) : (
        renderMarkdownPreviewTree(block.tree, components)
      )}
    </div>
  )
})

export function MarkdownDiffChangeMarker({
  rowId,
  side,
  kind,
  active = false
}: {
  rowId: string
  side: 'original' | 'modified'
  kind: 'added' | 'removed'
  active?: boolean
}): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      data-diff-row-id={rowId}
      data-diff-kind={kind}
      data-diff-side={side}
      data-diff-marker="true"
      data-diff-active={active || undefined}
      className={cn(
        'markdown-diff-marker',
        kind === 'added' ? 'markdown-diff-marker-added' : 'markdown-diff-marker-removed',
        active && 'markdown-diff-marker-active'
      )}
    />
  )
}

export function MarkdownDiffFrontMatterCard({
  frontMatter,
  side,
  active = false
}: {
  frontMatter: MarkdownFrontMatterDiff
  side: 'original' | 'modified'
  active?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const value = side === 'original' ? frontMatter.original : frontMatter.modified
  if (value === null) {
    return null
  }
  const toneClass =
    frontMatter.kind === 'removed' || (frontMatter.kind === 'modified' && side === 'original')
      ? 'markdown-diff-block-removed'
      : frontMatter.kind === 'added' || (frontMatter.kind === 'modified' && side === 'modified')
        ? 'markdown-diff-block-added'
        : 'markdown-diff-block-unchanged'

  return (
    <div
      data-diff-row-id="md-diff-frontmatter"
      data-diff-kind={frontMatter.kind}
      data-diff-side={side}
      data-diff-active={active || undefined}
      className={cn('markdown-diff-block', toneClass, active && 'markdown-diff-block-active')}
    >
      <div className="rounded border border-border/60 bg-muted/40 px-3 py-2">
        <div className="mb-1 text-3xs font-medium uppercase tracking-wider text-muted-foreground">
          {t('auto.components.editor.MarkdownPreview.2b2b31382c', 'Front Matter')}
        </div>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono text-xs text-muted-foreground scrollbar-editor">
          {value}
        </pre>
      </div>
    </div>
  )
}

export function MarkdownDiffEmptyPane({
  side,
  otherSideHasContent
}: {
  side: 'original' | 'modified'
  otherSideHasContent: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const message =
    side === 'original'
      ? otherSideHasContent
        ? t('editor.markdownDiff.emptyOriginal', 'New file — no original content')
        : t('editor.markdownDiff.emptyDocument', 'Empty Markdown document')
      : otherSideHasContent
        ? t('editor.markdownDiff.emptyModified', 'File deleted — no modified content')
        : t('editor.markdownDiff.emptyDocument', 'Empty Markdown document')

  return (
    <div className="flex min-h-24 items-center justify-center px-4 py-8 text-center text-xs text-muted-foreground">
      {message}
    </div>
  )
}

export function MarkdownDiffFallbackNotice({
  reason,
  onSwitchToSource
}: {
  reason: 'oversized' | 'complexity-limit'
  onSwitchToSource?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const message =
    reason === 'oversized'
      ? t(
          'editor.markdownDiff.tooLarge',
          'File exceeds the {{limit}} rendered diff limit. Switch to source diff to inspect changes.',
          { limit: formatBytes(MARKDOWN_DIFF_MAX_BYTES) }
        )
      : t(
          'editor.markdownDiff.complexityLimit',
          'This document exceeds the rendered diff complexity limit. Switch to source diff to inspect changes.'
        )

  return (
    <div className="flex h-full min-h-36 flex-col items-center justify-center gap-3 px-6 py-8 text-center text-sm text-muted-foreground">
      <span>{message}</span>
      {onSwitchToSource ? (
        <Button type="button" variant="outline" size="sm" onClick={onSwitchToSource}>
          {t('editor.markdownDiff.switchToSource', 'Switch to source diff')}
        </Button>
      ) : null}
    </div>
  )
}
