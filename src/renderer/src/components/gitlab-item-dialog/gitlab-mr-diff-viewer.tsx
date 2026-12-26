import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { editor as monacoEditor } from 'monaco-editor'
import { DiffSectionItem } from '@/components/editor/diff/sections/DiffSectionItem'
import { getDiffSectionRowEstimatedHeight } from '@/components/editor/diff/sections/diff-section-layout'
import { getDiffContentSignature } from '@/components/editor/diff/sections/diff-content-signature'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import type { DiffSectionItemProps } from '@/components/editor/diff/sections/diff-section-item-props'
import type { DecoratedDiffComment } from '@/components/diff-comments/decorated-diff-comment'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { GitLabMRFile, MRComment } from '../../../../shared/gitlab/gitlab-types'
import { buildGitLabMRDiffEntries } from './gitlab-mr-diff-sections'

export type GitLabMRDiffViewerProps = {
  files: readonly GitLabMRFile[]
  comments?: readonly MRComment[]
  openInGitLabUrl?: string
  onAddLineComment?: (
    section: DiffSection,
    args: { lineNumber: number; startLine?: number; body: string }
  ) => Promise<boolean>
}

const EMPTY_COMMENTS: readonly MRComment[] = []

function getGitLabMRDiffSignature(files: readonly GitLabMRFile[]): string {
  const parts = files.map(
    (file) =>
      `${file.path}\0${file.oldPath ?? ''}\0${file.status}\0${file.additions}\0${file.deletions}\0${file.isBinary ? '1' : '0'}\0${file.diff ?? ''}`
  )
  return getDiffContentSignature(parts.join('\u0001'))
}

function buildGitLabInlineComments(
  comments: readonly MRComment[],
  intlLocale: string
): DecoratedDiffComment[] {
  return comments.flatMap((comment): DecoratedDiffComment[] => {
    if (
      !comment.path ||
      comment.line === undefined ||
      comment.line < 1 ||
      comment.side === 'LEFT' ||
      comment.isOutdated
    ) {
      return []
    }
    const createdAtMs = new Date(comment.createdAt).getTime()
    return [
      {
        id: `gitlab-mr-comment:${comment.id}`,
        worktreeId: '',
        filePath: comment.path,
        source: 'diff',
        ...(comment.startLine !== undefined ? { startLine: comment.startLine } : {}),
        lineNumber: comment.line,
        body: comment.body,
        createdAt: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(),
        side: 'modified',
        author: comment.author,
        authorAvatarUrl: comment.authorAvatarUrl,
        ...(Number.isFinite(createdAtMs)
          ? {
              createdAtLabel: formatUiRelativeTimeFromDate(comment.createdAt, undefined, intlLocale)
            }
          : {}),
        ...(comment.url ? { url: comment.url } : {}),
        canDelete: false,
        canEdit: false
      }
    ]
  })
}

export function GitLabMRDiffViewer(props: GitLabMRDiffViewerProps): React.JSX.Element {
  const [sideBySide, setSideBySide] = useState(false)
  const signature = useMemo(() => getGitLabMRDiffSignature(props.files), [props.files])
  return (
    <GitLabMRDiffSections
      key={signature}
      {...props}
      signature={signature}
      comments={props.comments ?? EMPTY_COMMENTS}
      sideBySide={sideBySide}
      onToggleSideBySide={() => setSideBySide((previous) => !previous)}
    />
  )
}

function GitLabMRDiffSections({
  files,
  comments,
  openInGitLabUrl,
  onAddLineComment,
  signature,
  sideBySide,
  onToggleSideBySide
}: GitLabMRDiffViewerProps & {
  comments: readonly MRComment[]
  signature: string
  sideBySide: boolean
  onToggleSideBySide: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const isDark = useDocumentDarkTheme()
  // The keyed mount fixes this file set, so its entries stay immutable for the section state.
  const [entries] = useState(() => buildGitLabMRDiffEntries(files, `gitlab-mr:${signature}`))
  const [sections, setSections] = useState<DiffSection[]>(() =>
    entries.flatMap((entry) => (entry.kind === 'section' ? [entry.section] : []))
  )
  const [sectionHeights, setSectionHeights] = useState<Record<number, number>>({})
  const modifiedEditorsRef = useRef<Map<number, monacoEditor.IStandaloneCodeEditor>>(new Map())
  const handleSectionSaveRef = useRef<(index: number, mode?: 'overwrite') => Promise<void>>(
    async () => {}
  )

  const sectionIndexByEntry = useMemo(() => {
    const indexes: number[] = []
    let nextIndex = 0
    for (const entry of entries) {
      if (entry.kind === 'section') {
        indexes.push(nextIndex)
        nextIndex += 1
      } else {
        indexes.push(-1)
      }
    }
    return indexes
  }, [entries])
  const commentableByKey = useMemo(() => {
    const byKey = new Map<string, readonly number[]>()
    for (const entry of entries) {
      if (entry.kind === 'section') {
        byKey.set(entry.section.key, entry.commentableNewLines)
      }
    }
    return byKey
  }, [entries])
  const getCommentableLineNumbers: NonNullable<DiffSectionItemProps['getCommentableLineNumbers']> =
    useCallback((section) => commentableByKey.get(section.key), [commentableByKey])
  const inlineComments = useMemo(
    () => buildGitLabInlineComments(comments, intlLocale),
    [comments, intlLocale]
  )

  const loadSection = useCallback(() => {}, [])
  const toggleSection = useCallback((index: number) => {
    setSections((previous) =>
      previous.map((section, sectionIndex) =>
        sectionIndex === index ? { ...section, collapsed: !section.collapsed } : section
      )
    )
  }, [])
  const openSection = useCallback(() => {
    if (openInGitLabUrl) {
      openAppHttpLink(openInGitLabUrl)
    }
  }, [openInGitLabUrl])
  const allSectionsCollapsed = sections.length > 0 && sections.every((section) => section.collapsed)
  const setAllSectionsCollapsed = useCallback((collapsed: boolean) => {
    setSections((previous) =>
      previous.map((section) =>
        section.collapsed === collapsed ? section : { ...section, collapsed }
      )
    )
  }, [])
  const openSectionTitle = t('auto.components.GitLabItemDialog.f2e64d1c20', 'Open in GitLab')
  const addLineCommentLabel = t('auto.components.GitLabItemDialog.84012fa8fb', 'Comment')
  const addLineCommentPlaceholder = t(
    'auto.components.GitLabItemDialog.21f8dde18a',
    'Inline comment'
  )

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          className="min-w-20 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => setAllSectionsCollapsed(!allSectionsCollapsed)}
        >
          {allSectionsCollapsed
            ? t('auto.components.GitHubItemDialog.3c19ec3069', 'Expand All')
            : t('auto.components.GitHubItemDialog.d00a0a7f8f', 'Collapse All')}
        </button>
        <button
          type="button"
          className="min-w-24 rounded border border-border px-2 py-0.5 text-center text-xs text-muted-foreground transition-colors hover:text-foreground"
          onClick={onToggleSideBySide}
        >
          {sideBySide
            ? t('auto.components.GitHubItemDialog.6e43a16435', 'Inline')
            : t('auto.components.GitHubItemDialog.31770bef03', 'Side by Side')}
        </button>
      </div>
      <div className="rounded-md border border-border/50 bg-background">
        {entries.map((entry, entryIndex) => {
          if (entry.kind !== 'section') {
            return (
              <GitLabMRFileFallback
                key={entry.file.path}
                file={entry.file}
                diff={entry.kind === 'raw' ? entry.diff : undefined}
              />
            )
          }
          const sectionIndex = sectionIndexByEntry[entryIndex]
          const section = sectionIndex >= 0 ? sections[sectionIndex] : undefined
          if (!section) {
            return null
          }
          return (
            <LazyGitLabDiffSection
              key={section.key}
              itemProps={{
                section,
                index: sectionIndex,
                isBranchMode: false,
                sideBySide,
                isDark,
                sectionHeight: sectionHeights[sectionIndex],
                inlineComments,
                loadSection,
                retrySection: loadSection,
                toggleSection,
                openSection,
                openSectionTitle,
                onAddLineComment,
                addLineCommentLabel,
                addLineCommentPlaceholder,
                getCommentableLineNumbers,
                setSectionHeights,
                setSections,
                modifiedEditorsRef,
                handleSectionSaveRef
              }}
            />
          )
        })}
      </div>
    </div>
  )
}

function LazyGitLabDiffSection({
  itemProps
}: {
  itemProps: DiffSectionItemProps
}): React.JSX.Element {
  const { section } = itemProps
  const [mounted, setMounted] = useState(false)
  const placeholderRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (mounted) {
      return
    }
    if (typeof IntersectionObserver === 'undefined') {
      setMounted(true)
      return
    }
    const node = placeholderRef.current
    if (!node) {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setMounted(true)
          observer.disconnect()
        }
      },
      { rootMargin: '240px 0px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [mounted])

  if (mounted) {
    return <DiffSectionItem {...itemProps} />
  }
  return (
    <div
      ref={placeholderRef}
      className="border-b border-border"
      style={{ height: getDiffSectionRowEstimatedHeight(section, undefined) }}
    >
      <div className="flex h-7 items-center px-3 text-xs text-muted-foreground">
        <span className="truncate font-mono">{section.path}</span>
      </div>
    </div>
  )
}

function GitLabMRFileFallback({
  file,
  diff
}: {
  file: GitLabMRFile
  diff?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="border-b border-border last:border-b-0">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <div className="min-w-0">
          <div className="break-all font-mono text-xs text-foreground">{file.path}</div>
          {file.oldPath ? (
            <div className="break-all font-mono text-[11px] text-muted-foreground">
              {t('auto.components.GitLabItemDialog.a7eb4f4916', 'from')} {file.oldPath}
            </div>
          ) : null}
        </div>
        <div className="shrink-0 text-[11px] text-muted-foreground">
          <span className="text-[color:var(--git-decoration-added)]">+{file.additions}</span>{' '}
          <span className="text-[color:var(--git-decoration-deleted)]">-{file.deletions}</span>
        </div>
      </div>
      {diff ? (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words px-3 pb-2 font-mono text-[11px] leading-4 text-foreground scrollbar-sleek">
          {diff}
        </pre>
      ) : (
        <div className="px-3 pb-3 text-xs text-muted-foreground">
          {t('auto.components.GitLabItemDialog.007423f585', 'Diff content unavailable.')}
        </div>
      )}
    </div>
  )
}
