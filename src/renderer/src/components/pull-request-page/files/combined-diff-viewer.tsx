import { githubCommentImageUploadAddress } from '@/components/github/github-comment-image-upload-address'
import {
  combinedDiffViewportAttributes,
  combinedDiffRowAttributes
} from '@/components/editor/combined-diff/scroll-viewport/combined-diff-viewport'
import React, {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { editor as monacoEditor } from 'monaco-editor'
import { useTranslate } from '@/i18n/use-translate'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { DiffSectionItem } from '@/components/editor/diff/sections/DiffSectionItem'
import { CombinedDiffFileTree } from '../../editor/combined-diff/browse-files/combined-diff-file-tree'
import { useCombinedDiffSectionIndexMap } from '../../editor/combined-diff/resolve-changes/use-combined-diff-section-index-map'
import { handleCombinedDiffFileTreeNavigation } from '../../editor/combined-diff/browse-files/combined-diff-file-tree-navigation'
import { getDiffSectionRowEstimatedHeight } from '@/components/editor/diff/sections/diff-section-layout'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import { getCombinedDiffBranchEntriesInTreeOrder } from '../../editor/combined-diff/browse-files/combined-diff-file-tree-filter'
import type { CombinedDiffFileTreeEntry } from '../../editor/combined-diff/resolve-changes/combined-diff-section-identity'
import { isPRFileViewed } from '@/components/github/pr-file-content-size'
import {
  PR_DIFF_OVERSCAN,
  getPRFileSectionKey,
  gitHubPRFileToBranchEntry,
  type PRFilesCombinedDiffViewerProps
} from '@/components/github/pr-file-diff-mapping'
import { githubRepoIdentityKey } from '../../../../../shared/github/repositories/repository-identity-key'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { prFilesDiffScrollTopCache, prFilesDiffViewStateCache } from '../cache/files-diff-view'
import { PRFilesDiffToolbar, useUserFileTreeToggle } from './toolbar'
import { usePRViewedFold } from './viewed-toggle'
import { addPullRequestLineComment } from './line-comment'
import { usePRFileSectionLoader } from './section-loader'
import { usePRFilesDiffViewPersistence } from './view-restore'
import { buildInlineReviewComments } from './inline-comments'
import { usePRFileSectionHeights } from './section-heights'
import { usePRFileActiveSection } from './active-section'
import { openPullRequestFileOnGitHub } from './github-file-link'

export function PRFilesCombinedDiffViewer({
  files,
  comments,
  repoPath,
  repoId,
  sourceContext,
  prNumber,
  prRepo,
  prUrl,
  headSha,
  baseSha,
  pendingViewedPaths,
  onCommentAdded,
  onViewedChange
}: PRFilesCombinedDiffViewerProps): React.JSX.Element {
  const t = useTranslate()
  const isDark = useDocumentDarkTheme()
  const diffEntrySignature = useMemo(
    () =>
      JSON.stringify(
        files.map((file) => ({
          path: file.path,
          oldPath: file.oldPath ?? null,
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
          isBinary: file.isBinary
        }))
      ),
    [files]
  )
  const entries = useMemo(
    () => getCombinedDiffBranchEntriesInTreeOrder('commit', files.map(gitHubPRFileToBranchEntry)),
    // The signature captures branch-entry inputs; avoid array-identity churn without render-phase ref writes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [diffEntrySignature]
  )
  const fileByPath = useMemo(() => new Map(files.map((file) => [file.path, file])), [files])
  // Why: an inline arrow here re-keys every mounted row's comment decorator on every render.
  const getCommentableLineNumbers = useCallback(
    (section: DiffSection): readonly number[] | undefined =>
      fileByPath.get(section.path)?.reviewCommentLineNumbers,
    [fileByPath]
  )
  const inlineReviewComments = useMemo(
    () => buildInlineReviewComments(comments, repoId, prNumber),
    [comments, prNumber, repoId]
  )
  // Why: section contents are fetched through sourceContext, so local and remote hosts must not share cache entries.
  const sourceScope = sourceContext?.hostId ?? LOCAL_EXECUTION_HOST_ID
  const entrySignature = useMemo(
    () =>
      JSON.stringify({
        repoId,
        prNumber,
        prRepo: prRepo ? githubRepoIdentityKey(prRepo) : null,
        sourceScope,
        headSha: headSha ?? null,
        baseSha: baseSha ?? null,
        files: diffEntrySignature
      }),
    [baseSha, diffEntrySignature, headSha, prNumber, prRepo, repoId, sourceScope]
  )
  const viewStateKey = useMemo(
    () =>
      [repoId || repoPath, prNumber, prRepo ? githubRepoIdentityKey(prRepo) : '', sourceScope].join(
        '\0'
      ),
    [prNumber, prRepo, repoId, repoPath, sourceScope]
  )
  const [sections, setSections] = useState<DiffSection[]>([])
  const [sideBySide, setSideBySide] = useState(false)
  const [fileTreeCollapsed, setFileTreeCollapsed] = useState(false)
  const treeToggle = useUserFileTreeToggle(fileTreeCollapsed, setFileTreeCollapsed)
  const [sectionHeights, setSectionHeights] = usePRFileSectionHeights(entrySignature)
  const [activeTreeSectionKey, setActiveTreeSectionKey] = usePRFileActiveSection(entrySignature)
  // Why: short virtualizer-key token; entrySignature serializes every file and would be copied into every item key.
  const [entryRevision, setEntryRevision] = useState(0)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const pendingRestoreScrollTopRef = useRef<number | null>(null)
  const loadedIndicesRef = useRef<Set<number>>(new Set())
  const loadingIndicesRef = useRef<Set<number>>(new Set())
  const sectionsRef = useRef<DiffSection[]>([])
  const generationRef = useRef(0)
  const modifiedEditorsRef = useRef<Map<number, monacoEditor.IStandaloneCodeEditor>>(new Map())
  const handleSectionSaveRef = useRef<(index: number) => Promise<void>>(async () => {})
  useLayoutEffect(() => {
    // Why: keep the loader/navigation callbacks reading the latest sections without a render-phase ref write.
    sectionsRef.current = sections
  })

  // Why: viewed state seeds the fold once per entry set; later toggles fold their own section.
  const isFileViewedAtLoad = useEffectEvent((path: string): boolean => {
    const file = fileByPath.get(path)
    return file ? isPRFileViewed(file) : false
  })

  useEffect(() => {
    // Why: bump generation so stale async diff loads from the previous view can't patch the restored sections.
    generationRef.current += 1
    setEntryRevision((revision) => revision + 1)
    const cached = prFilesDiffViewStateCache.get(viewStateKey)
    if (cached && cached.entrySignature === entrySignature) {
      const restoredSections = cached.sections
      loadedIndicesRef.current = new Set(
        cached.loadedIndices.filter((index) => !restoredSections[index]?.loading)
      )
      loadingIndicesRef.current.clear()
      setSections(restoredSections)
      setSectionHeights(cached.sectionHeights)
      setSideBySide(cached.sideBySide)
      setFileTreeCollapsed(cached.fileTreeCollapsed)
      setActiveTreeSectionKey(cached.activeTreeSectionKey)
      pendingRestoreScrollTopRef.current =
        prFilesDiffScrollTopCache.get(viewStateKey) ?? cached.scrollTop
      return
    }

    loadedIndicesRef.current.clear()
    loadingIndicesRef.current.clear()
    pendingRestoreScrollTopRef.current = prFilesDiffScrollTopCache.get(viewStateKey) ?? null
    setSections(
      entries.map((entry) => ({
        key: getPRFileSectionKey(entry.path),
        path: entry.path,
        oldPath: entry.oldPath,
        status: entry.status,
        added: entry.added,
        removed: entry.removed,
        originalContent: '',
        modifiedContent: '',
        collapsed: isFileViewedAtLoad(entry.path),
        loading: true,
        error: undefined,
        dirty: false,
        diffResult: null,
        largeDiffRenderLimit: null
      }))
    )
  }, [entries, entrySignature, setActiveTreeSectionKey, setSectionHeights, viewStateKey])

  const getVisibleIndicesRef = useRef<() => number[]>(() => [])
  const {
    loadSection,
    retrySection,
    toggleSection: toggleLoadedSection,
    setAllSectionsCollapsed: setAllLoadedSectionsCollapsed
  } = usePRFileSectionLoader({
    sectionsRef,
    loadedIndicesRef,
    loadingIndicesRef,
    generationRef,
    fileByPath,
    repoPath,
    repoId,
    sourceContext,
    prNumber,
    prRepo,
    headSha,
    baseSha,
    setSections,
    setSectionHeights,
    getVisibleIndicesRef
  })
  const { renderViewedCheckbox, toggleSection, setAllSectionsCollapsed } = usePRViewedFold({
    fileByPath,
    pendingViewedPaths,
    onViewedChange,
    sectionsRef,
    generationRef,
    toggleSection: toggleLoadedSection,
    setAllSectionsCollapsed: setAllLoadedSectionsCollapsed,
    scrollContainerRef
  })

  const allSectionsCollapsed = sections.length > 0 && sections.every((section) => section.collapsed)
  const sectionIndexByKey = useCombinedDiffSectionIndexMap({ entrySignature, sections })
  const visibleActiveTreeSectionKey =
    activeTreeSectionKey && sectionIndexByKey.has(activeTreeSectionKey)
      ? activeTreeSectionKey
      : null
  const viewedSectionKeys = useMemo(
    () => new Set(files.filter(isPRFileViewed).map((file) => getPRFileSectionKey(file.path))),
    [files]
  )

  const virtualizer = useVirtualizer({
    count: sections.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: (index) => {
      const section = sections[index]
      if (!section) {
        return 88
      }
      return getDiffSectionRowEstimatedHeight(section, sectionHeights[index])
    },
    overscan: PR_DIFF_OVERSCAN,
    getItemKey: (index) => {
      const section = sections[index]
      return section
        ? `${section.key}:${section.collapsed ? 'collapsed' : 'expanded'}:${entryRevision}`
        : `${index}:${entryRevision}`
    }
  })

  useLayoutEffect(() => {
    getVisibleIndicesRef.current = () => virtualizer.getVirtualItems().map((item) => item.index)
    virtualizer.measure()
  }, [sideBySide, virtualizer])

  usePRFilesDiffViewPersistence({
    sections,
    entriesLength: entries.length,
    viewStateKey,
    entrySignature,
    sectionHeights,
    sideBySide,
    fileTreeCollapsed,
    activeTreeSectionKey: visibleActiveTreeSectionKey,
    loadedIndicesRef,
    scrollContainerRef,
    pendingRestoreScrollTopRef
  })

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
    [sectionIndexByKey, setActiveTreeSectionKey, toggleSection, virtualizer]
  )

  const openFileOnGitHub = useCallback(
    (index: number) => {
      const path = sectionsRef.current[index]?.path
      if (path) {
        void openPullRequestFileOnGitHub(prUrl, path)
      }
    },
    [prUrl]
  )

  const handleAddLineComment = useCallback(
    async (
      section: DiffSection,
      {
        lineNumber,
        startLine,
        body
      }: {
        lineNumber: number
        startLine?: number
        body: string
      }
    ) =>
      addPullRequestLineComment({
        headSha,
        section,
        lineNumber,
        startLine,
        body,
        repoPath,
        repoId,
        sourceContext,
        prNumber,
        prRepo,
        onCommentAdded
      }),
    [headSha, onCommentAdded, prNumber, prRepo, repoId, repoPath, sourceContext]
  )

  const openOnGitHubTitle = t(
    'auto.components.PullRequestPage.openFileOnGitHub',
    'Open file on GitHub'
  )
  const addCommentLabel = t('auto.components.GitHubItemDialog.bf43425540', 'Comment')
  const addCommentPlaceholder = t(
    'auto.components.GitHubItemDialog.86d84a17ca',
    'Add a review comment'
  )
  const imageUploadAddress = useCallback(
    () => githubCommentImageUploadAddress({ repoPath, repoId, sourceContext, type: 'pr', prRepo }),
    [prRepo, repoId, repoPath, sourceContext]
  )

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <PRFilesDiffToolbar
        files={files}
        fileTreeCollapsed={fileTreeCollapsed}
        allSectionsCollapsed={allSectionsCollapsed}
        sideBySide={sideBySide}
        onFileTreeCollapsedChange={treeToggle.toggle}
        treeToggleUserInitiatedRef={treeToggle.userInitiatedRef}
        onToggleAllCollapsed={() => setAllSectionsCollapsed(!allSectionsCollapsed)}
        onSideBySideChange={setSideBySide}
      />
      <div className="flex min-h-0 flex-1">
        {/* Why: below ~670px the tree would leave the diff too narrow to read; the toolbar hides its toggle too. */}
        <div className="contents @max-2xl:hidden">
          <CombinedDiffFileTree
            mode="commit"
            worktreePath={repoPath}
            entries={entries}
            sectionIndexByKey={sectionIndexByKey}
            activeSectionKey={visibleActiveTreeSectionKey}
            viewedSectionKeys={viewedSectionKeys}
            collapsed={fileTreeCollapsed}
            onCollapsedChange={treeToggle.toggle}
            onNavigate={handleTreeNavigate}
          />
        </div>
        <div
          {...combinedDiffViewportAttributes}
          ref={scrollContainerRef}
          className="min-w-0 flex-1 overflow-auto scrollbar-editor"
        >
          <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const section = sections[virtualItem.index]
              if (!section) {
                return null
              }
              return (
                <div
                  key={virtualItem.key}
                  {...combinedDiffRowAttributes}
                  data-index={virtualItem.index}
                  ref={virtualizer.measureElement}
                  className="absolute left-0 top-0 w-full"
                  style={{ top: `${virtualItem.start}px` }}
                >
                  <DiffSectionItem
                    section={section}
                    index={virtualItem.index}
                    isBranchMode={false}
                    sideBySide={sideBySide}
                    isDark={isDark}
                    sectionHeight={sectionHeights[virtualItem.index]}
                    worktreeId={`github-pr:${repoId}:${prNumber}`}
                    inlineComments={inlineReviewComments}
                    loadSection={loadSection}
                    retrySection={retrySection}
                    toggleSection={toggleSection}
                    openSection={openFileOnGitHub}
                    openSectionTitle={openOnGitHubTitle}
                    renderHeaderTrailingContent={renderViewedCheckbox}
                    imageUploadAddress={imageUploadAddress}
                    onAddLineComment={handleAddLineComment}
                    addLineCommentLabel={addCommentLabel}
                    addLineCommentPlaceholder={addCommentPlaceholder}
                    getCommentableLineNumbers={getCommentableLineNumbers}
                    setSectionHeights={setSectionHeights}
                    setSections={setSections}
                    modifiedEditorsRef={modifiedEditorsRef}
                    handleSectionSaveRef={handleSectionSaveRef}
                  />
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
