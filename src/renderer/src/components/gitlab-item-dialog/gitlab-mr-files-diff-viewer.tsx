import { toast } from 'sonner'
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { editor as monacoEditor } from 'monaco-editor'
import { useTranslate } from '@/i18n/use-translate'
import { useSidebarRowsVirtualizer } from '@/components/sidebar/worktree-list/viewport/use-virtualizer'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { getDiffSectionRowEstimatedHeight } from '@/components/editor/diff/sections/diff-section-layout'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import { useCombinedDiffSectionIndexMap } from '@/components/editor/combined-diff/resolve-changes/use-combined-diff-section-index-map'
import { handleCombinedDiffFileTreeNavigation } from '@/components/editor/combined-diff/browse-files/combined-diff-file-tree-navigation'
import { getCombinedDiffBranchEntriesInTreeOrder } from '@/components/editor/combined-diff/browse-files/combined-diff-file-tree-filter'
import type { CombinedDiffFileTreeEntry } from '@/components/editor/combined-diff/resolve-changes/combined-diff-section-identity'
import {
  PR_DIFF_OVERSCAN,
  getPRFileSectionKey,
  mapPRFileStatus
} from '@/components/github/pr-file-diff-mapping'
import { buildInlineReviewComments } from '@/components/pull-request-page/files/inline-comments'
import { PRFilesCombinedDiffBody } from '@/components/github-item-dialog/inspect-pull-request/pr-files-combined-diff-body'
import {
  retryPRFilesCombinedDiffSection,
  setAllPRFilesCombinedDiffSectionsCollapsed,
  togglePRFilesCombinedDiffSection
} from '@/components/github-item-dialog/inspect-pull-request/pr-files-combined-diff-load'
import type { GitBranchChangeEntry } from '../../../../shared/git/diff/git-diff-compare-types'
import type { PRComment } from '../../../../shared/github/comments/comment-types'
import type {
  GitLabMRFile,
  GitLabMRFileContents,
  MRComment
} from '../../../../shared/gitlab/gitlab-types'
import {
  getGitLabCommentableNewLines,
  getGitLabSingleCommentLine
} from '../../../../shared/gitlab/mr-inline-comment-position'
import { GitLabFileDiffFallback } from './gitlab-file-diff-fallback'
import {
  getGitLabFileFallbackKind,
  loadGitLabMRFileDiff,
  type GitLabMRFileContentsRequest
} from './gitlab-mr-file-diff-load'

type Props = {
  files: GitLabMRFile[]
  repoPath: string
  comments: MRComment[]
  repoId: string
  iid: number
  mrUrl: string
  baseSha?: string
  headSha?: string
  readContents: (
    request: GitLabMRFileContentsRequest,
    wakeWslDistro: boolean
  ) => Promise<GitLabMRFileContents>
  onAddLineComment: (path: string, line: number, body: string) => Promise<boolean>
}

function toBranchEntry(file: GitLabMRFile): GitBranchChangeEntry {
  return {
    path: file.path,
    oldPath: file.oldPath,
    status: mapPRFileStatus(file.status),
    added: file.additions,
    removed: file.deletions
  }
}

// Inline notes need only the shared placement fields, which GitLab notes carry with the same meaning.
function toPlacedComment(comment: MRComment): PRComment {
  return {
    id: comment.id,
    author: comment.author,
    authorAvatarUrl: comment.authorAvatarUrl,
    body: comment.body,
    createdAt: comment.createdAt,
    url: comment.url,
    path: comment.path,
    threadId: comment.threadId,
    isResolved: comment.isResolved,
    isOutdated: comment.isOutdated,
    side: comment.side,
    line: comment.line,
    startLine: comment.startLine
  }
}

export function GitLabMRFilesDiffViewer(props: Props): React.JSX.Element {
  const { files, repoId, iid, baseSha, headSha } = props
  const signature = useMemo(
    () =>
      JSON.stringify([
        repoId,
        iid,
        baseSha,
        headSha,
        files.map((file) => [file.path, file.oldPath, file.status, file.diff?.length])
      ]),
    [baseSha, files, headSha, iid, repoId]
  )
  const [sideBySide, setSideBySide] = useState(false)
  const [fileTreeCollapsed, setFileTreeCollapsed] = useState(false)
  return (
    <GitLabMRFilesDiffSections
      key={signature}
      {...props}
      signature={signature}
      sideBySide={sideBySide}
      setSideBySide={setSideBySide}
      fileTreeCollapsed={fileTreeCollapsed}
      setFileTreeCollapsed={setFileTreeCollapsed}
    />
  )
}

function GitLabMRFilesDiffSections({
  files,
  repoPath,
  comments,
  repoId,
  iid,
  mrUrl,
  baseSha,
  headSha,
  readContents,
  onAddLineComment,
  signature,
  sideBySide,
  setSideBySide,
  fileTreeCollapsed,
  setFileTreeCollapsed
}: Props & {
  signature: string
  sideBySide: boolean
  setSideBySide: React.Dispatch<React.SetStateAction<boolean>>
  fileTreeCollapsed: boolean
  setFileTreeCollapsed: (next: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const isDark = useDocumentDarkTheme()
  const [entries] = useState(() =>
    getCombinedDiffBranchEntriesInTreeOrder('commit', files.map(toBranchEntry))
  )
  const [sections, setSections] = useState<DiffSection[]>(() =>
    entries.map((entry) => ({
      key: getPRFileSectionKey(entry.path),
      path: entry.path,
      oldPath: entry.oldPath,
      status: entry.status,
      added: entry.added,
      removed: entry.removed,
      originalContent: '',
      modifiedContent: '',
      collapsed: false,
      loading: true,
      error: undefined,
      dirty: false,
      diffResult: null,
      largeDiffRenderLimit: null
    }))
  )
  const fileByPath = useMemo(() => new Map(files.map((file) => [file.path, file])), [files])
  const commentableLinesByPath = useMemo(
    () => new Map(files.map((file) => [file.path, getGitLabCommentableNewLines(file.diff)])),
    [files]
  )
  const getCommentableLineNumbers = useCallback(
    (section: DiffSection): readonly number[] | undefined =>
      commentableLinesByPath.get(section.path) ?? [],
    [commentableLinesByPath]
  )
  const worktreeKey = `gitlab:${repoId}`
  const inlineReviewComments = useMemo(
    () => buildInlineReviewComments(comments.map(toPlacedComment), worktreeKey, iid),
    [comments, iid, worktreeKey]
  )
  const [sectionHeights, setSectionHeights] = useState<Record<number, number>>({})
  const [activeTreeSectionKey, setActiveTreeSectionKey] = useState<string | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const loadedIndicesRef = useRef<Set<number>>(new Set())
  const loadingIndicesRef = useRef<Set<number>>(new Set())
  const wakeIndicesRef = useRef<Set<number>>(new Set())
  const sectionsRef = useRef<DiffSection[]>(sections)
  const modifiedEditorsRef = useRef<Map<number, monacoEditor.IStandaloneCodeEditor>>(new Map())
  const handleSectionSaveRef = useRef<(index: number) => Promise<void>>(async () => {})

  useLayoutEffect(() => {
    sectionsRef.current = sections
  }, [sections])

  const loadSection = useCallback(
    (index: number) => {
      const section = sectionsRef.current[index]
      const file = section ? fileByPath.get(section.path) : undefined
      if (
        !section ||
        !file ||
        section.collapsed ||
        loadedIndicesRef.current.has(index) ||
        loadingIndicesRef.current.has(index)
      ) {
        return
      }
      loadingIndicesRef.current.add(index)
      const wakeWslDistro = wakeIndicesRef.current.delete(index)
      void loadGitLabMRFileDiff({
        file,
        refs: { baseSha, headSha },
        readContents: (request) => readContents(request, wakeWslDistro)
      }).then(({ result, largeDiffRenderLimit, error }) => {
        loadingIndicesRef.current.delete(index)
        loadedIndicesRef.current.add(index)
        setSections((prev) =>
          prev.map((current, currentIndex) =>
            currentIndex === index
              ? {
                  ...current,
                  diffResult: result,
                  originalContent: result.originalContent,
                  modifiedContent: result.modifiedContent,
                  loading: false,
                  error,
                  largeDiffRenderLimit
                }
              : current
          )
        )
      })
    },
    [baseSha, fileByPath, headSha, readContents]
  )

  const retrySection = useCallback(
    (index: number) => {
      wakeIndicesRef.current.add(index)
      retryPRFilesCombinedDiffSection({
        index,
        loadedIndicesRef,
        loadingIndicesRef,
        setSectionHeights,
        setSections,
        loadSection
      })
    },
    [loadSection]
  )

  const toggleSection = useCallback(
    (index: number) => {
      if (sectionsRef.current[index]?.collapsed && !loadedIndicesRef.current.has(index)) {
        wakeIndicesRef.current.add(index)
      }
      togglePRFilesCombinedDiffSection({ index, sectionsRef, setSections, loadSection })
    },
    [loadSection]
  )

  const setAllSectionsCollapsed = useCallback(
    (collapsed: boolean) => {
      setAllPRFilesCombinedDiffSectionsCollapsed({
        collapsed,
        setSections,
        sectionsRef,
        loadSection
      })
    },
    [loadSection]
  )

  const allSectionsCollapsed = sections.length > 0 && sections.every((section) => section.collapsed)
  const sectionIndexByKey = useCombinedDiffSectionIndexMap({ entrySignature: signature, sections })
  const getItemKey = useCallback(
    (index: number) => {
      const section = sections[index]
      return section ? `${section.key}:${section.collapsed ? 'collapsed' : 'expanded'}` : `${index}`
    },
    [sections]
  )
  const { virtualizer } = useSidebarRowsVirtualizer<Element>({
    count: sections.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: (index) => {
      const section = sections[index]
      return section ? getDiffSectionRowEstimatedHeight(section, sectionHeights[index]) : 88
    },
    overscan: PR_DIFF_OVERSCAN,
    getItemKey
  })

  useLayoutEffect(() => {
    virtualizer.measure()
  }, [sideBySide, virtualizer])

  const handleTreeNavigate = useCallback(
    (entry: CombinedDiffFileTreeEntry) => {
      const navigatedIndex = handleCombinedDiffFileTreeNavigation({
        mode: 'commit',
        entry,
        sections: sectionsRef.current,
        sectionIndexByKey,
        toggleSection,
        scrollToIndex: (index) => virtualizer.scrollToIndex(index, { align: 'start' })
      })
      if (navigatedIndex !== null) {
        setActiveTreeSectionKey(sectionsRef.current[navigatedIndex]?.key ?? null)
      }
    },
    [sectionIndexByKey, toggleSection, virtualizer]
  )

  const openFilesOnGitLab = useCallback(() => {
    if (mrUrl) {
      openAppHttpLink(`${mrUrl.replace(/\/$/, '')}/diffs`)
    }
  }, [mrUrl])

  const handleAddLineComment = useCallback(
    async (
      section: DiffSection,
      target: { lineNumber: number; startLine?: number; body: string }
    ): Promise<boolean> => {
      const line = getGitLabSingleCommentLine(target)
      if (line === null) {
        toast.error(
          t(
            'auto.components.GitLabItemDialog.multiLineCommentUnsupported',
            'GitLab comments in Orca cover one line. Select a single line and try again.'
          )
        )
        return false
      }
      return onAddLineComment(section.path, line, target.body)
    },
    [onAddLineComment, t]
  )

  const renderSection = useCallback(
    (section: DiffSection, index: number): React.ReactNode => {
      const diff = fileByPath.get(section.path)?.diff
      const kind = getGitLabFileFallbackKind(section, diff)
      return kind ? (
        <GitLabFileDiffFallback
          section={section}
          diff={diff}
          onToggle={() => toggleSection(index)}
          onRetry={kind === 'read-error' ? () => retrySection(index) : undefined}
        />
      ) : null
    },
    [fileByPath, retrySection, toggleSection]
  )

  return (
    <PRFilesCombinedDiffBody
      toolbarSummary={t(
        'auto.components.GitLabItemDialog.filesChanged',
        '{{count}} files changed',
        {
          count: files.length,
          defaultValue_one: '{{count}} file changed'
        }
      )}
      repoPath={repoPath}
      worktreeId={`github-pr:${worktreeKey}:${iid}`}
      openSectionTitle={t(
        'auto.components.GitLabItemDialog.openFilesOnGitLab',
        'Open files on GitLab'
      )}
      renderSection={renderSection}
      fileTreeCollapsed={fileTreeCollapsed}
      allSectionsCollapsed={allSectionsCollapsed}
      sideBySide={sideBySide}
      setFileTreeCollapsed={setFileTreeCollapsed}
      setAllSectionsCollapsed={setAllSectionsCollapsed}
      setSideBySide={setSideBySide}
      entries={entries}
      sectionIndexByKey={sectionIndexByKey}
      activeTreeSectionKey={activeTreeSectionKey}
      viewedSectionKeys={EMPTY_KEYS}
      handleTreeNavigate={handleTreeNavigate}
      scrollContainerRef={scrollContainerRef}
      virtualizer={virtualizer}
      sections={sections}
      isDark={isDark}
      sectionHeights={sectionHeights}
      inlineReviewComments={inlineReviewComments}
      loadSection={loadSection}
      retrySection={retrySection}
      toggleSection={toggleSection}
      openSection={openFilesOnGitLab}
      renderViewedCheckbox={renderNothing}
      handleAddLineComment={handleAddLineComment}
      getCommentableLineNumbers={getCommentableLineNumbers}
      setSectionHeights={setSectionHeights}
      setSections={setSections}
      modifiedEditorsRef={modifiedEditorsRef}
      handleSectionSaveRef={handleSectionSaveRef}
    />
  )
}

const EMPTY_KEYS = new Set<string>()
const renderNothing = (): null => null
