import { githubCommentImageUploadAddress } from '@/components/github/github-comment-image-upload-address'
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { editor as monacoEditor } from 'monaco-editor'
import { useCombinedDiffSectionIndexMap } from '../../editor/combined-diff/resolve-changes/use-combined-diff-section-index-map'
import { handleCombinedDiffFileTreeNavigation } from '../../editor/combined-diff/browse-files/combined-diff-file-tree-navigation'
import { getDiffSectionRowEstimatedHeight } from '@/components/editor/diff/sections/diff-section-layout'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import { getCombinedDiffBranchEntriesInTreeOrder } from '../../editor/combined-diff/browse-files/combined-diff-file-tree-filter'
import type { CombinedDiffFileTreeEntry } from '../../editor/combined-diff/resolve-changes/combined-diff-section-identity'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import type { GitBranchChangeEntry } from '../../../../../shared/git/diff/git-diff-compare-types'
import { isPRFileViewed } from '@/components/github/pr-file-content-size'
import {
  PR_DIFF_OVERSCAN,
  getPRFileSectionKey,
  gitHubPRFileToBranchEntry,
  indexPRFiles,
  type PRFilesCombinedDiffViewerProps
} from '@/components/github/pr-file-diff-mapping'
import { buildInlineReviewComments } from '@/components/pull-request-page/files/inline-comments'
import { PRViewedCheckbox } from '@/components/github/PRViewedCheckbox'
import { PRFilesCombinedDiffBody } from './pr-files-combined-diff-body'
import { getPRFilesCombinedDiffSignature } from './pr-files-combined-diff-signature'
import {
  addPRFilesCombinedDiffLineComment,
  loadPRFilesCombinedDiffSection,
  retryPRFilesCombinedDiffSection,
  setAllPRFilesCombinedDiffSectionsCollapsed,
  togglePRFilesCombinedDiffSection
} from './pr-files-combined-diff-load'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useTranslate } from '@/i18n/use-translate'

type PRFilesCombinedDiffSectionsProps = PRFilesCombinedDiffViewerProps & {
  signature: string
  sideBySide: boolean
  setSideBySide: React.Dispatch<React.SetStateAction<boolean>>
  fileTreeCollapsed: boolean
  setFileTreeCollapsed: (next: boolean) => void
}

export function PRFilesCombinedDiffViewer(
  props: PRFilesCombinedDiffViewerProps
): React.JSX.Element {
  const { files, repoId, prNumber, prRepo, headSha, baseSha } = props
  const signature = useMemo(
    () =>
      getPRFilesCombinedDiffSignature({
        files,
        repoId,
        prNumber,
        prRepo,
        headSha,
        baseSha
      }),
    [baseSha, files, headSha, prNumber, prRepo, repoId]
  )
  // Why: view preferences outlive a diff-set swap, so they live above the keyed subtree.
  const [sideBySide, setSideBySide] = useState(false)
  const [fileTreeCollapsed, setFileTreeCollapsed] = useState(false)
  // Remount on signature changes to retire sections, loaded indices and in-flight results together.
  return (
    <PRFilesCombinedDiffSections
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

function PRFilesCombinedDiffSections({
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
  onViewedChange,
  signature,
  sideBySide,
  setSideBySide,
  fileTreeCollapsed,
  setFileTreeCollapsed
}: PRFilesCombinedDiffSectionsProps): React.JSX.Element {
  const t = useTranslate()
  const isDark = useDocumentDarkTheme()
  // The keyed mount fixes this file set; state preserves its identity without a render-time ref cache.
  const [entries] = useState<GitBranchChangeEntry[]>(() =>
    getCombinedDiffBranchEntriesInTreeOrder('commit', files.map(gitHubPRFileToBranchEntry))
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
  const { fileByPath, viewedSectionKeys } = useMemo(() => indexPRFiles(files), [files])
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
  const [sectionHeights, setSectionHeights] = useState<Record<number, number>>({})
  const [activeTreeSectionKey, setActiveTreeSectionKey] = useState<string | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const loadedIndicesRef = useRef<Set<number>>(new Set())
  const loadingIndicesRef = useRef<Set<number>>(new Set())
  const wakeIndicesRef = useRef<Set<number>>(new Set())
  const sectionsRef = useRef<DiffSection[]>(sections)
  const modifiedEditorsRef = useRef<Map<number, monacoEditor.IStandaloneCodeEditor>>(new Map())
  const handleSectionSaveRef = useRef<(index: number) => Promise<void>>(async () => {})

  // Sync after commit but before passive effects: collapsed sections remount and read this ref during their passive load.
  useLayoutEffect(() => {
    sectionsRef.current = sections
  }, [sections])

  const loadSection = useCallback(
    (index: number) => {
      loadPRFilesCombinedDiffSection({
        index,
        sectionsRef,
        loadedIndicesRef,
        loadingIndicesRef,
        wakeIndicesRef,
        fileByPath,
        repoPath,
        repoId,
        sourceContext,
        prNumber,
        prRepo,
        headSha,
        baseSha,
        setSections
      })
    },
    [baseSha, fileByPath, headSha, prNumber, prRepo, repoId, repoPath, sourceContext]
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
      // A loaded or loading section starts no load, so a mark would wait for a later passive one.
      if (
        sectionsRef.current[index]?.collapsed &&
        !loadedIndicesRef.current.has(index) &&
        !loadingIndicesRef.current.has(index)
      ) {
        wakeIndicesRef.current.add(index)
      } else {
        wakeIndicesRef.current.delete(index)
      }
      togglePRFilesCombinedDiffSection({
        index,
        sectionsRef,
        setSections,
        loadSection
      })
    },
    [loadSection]
  )

  const setAllSectionsCollapsed = useCallback(
    (collapsed: boolean) => {
      // Only sections this click loads; one already loaded keeps no mark for a later passive load.
      wakeIndicesRef.current = new Set(
        collapsed
          ? []
          : sectionsRef.current.flatMap((section, index) =>
              section.collapsed &&
              !loadedIndicesRef.current.has(index) &&
              !loadingIndicesRef.current.has(index)
                ? [index]
                : []
            )
      )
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

  const openFilesOnGitHub = useCallback(() => {
    openAppHttpLink(`${prUrl.replace(/\/$/, '')}/files`)
  }, [prUrl])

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
      addPRFilesCombinedDiffLineComment({
        section,
        lineNumber,
        startLine,
        body,
        headSha,
        repoPath,
        repoId,
        sourceContext,
        prNumber,
        prRepo,
        onCommentAdded
      }),
    [headSha, onCommentAdded, prNumber, prRepo, repoId, repoPath, sourceContext]
  )

  const renderViewedCheckbox = useCallback(
    (section: DiffSection) => {
      const file = fileByPath.get(section.path)
      if (!file) {
        return null
      }
      const viewed = isPRFileViewed(file)
      const pending = pendingViewedPaths.has(file.path)
      return (
        <PRViewedCheckbox
          checked={viewed}
          pending={pending}
          filePath={file.path}
          onToggle={() => {
            if (!pending) {
              void onViewedChange(file.path, !viewed)
            }
          }}
        />
      )
    },
    [fileByPath, onViewedChange, pendingViewedPaths]
  )

  const imageUploadAddress = useCallback(
    () => githubCommentImageUploadAddress({ repoPath, repoId, sourceContext, type: 'pr', prRepo }),
    [prRepo, repoId, repoPath, sourceContext]
  )

  return (
    <PRFilesCombinedDiffBody
      imageUploadAddress={imageUploadAddress}
      toolbarSummary={t(
        'auto.components.GitHubItemDialog.filesViewed',
        '{{viewed}} / {{count}} files viewed',
        {
          viewed: files.filter(isPRFileViewed).length,
          count: files.length,
          defaultValue_one: '{{viewed}} / {{count}} file viewed'
        }
      )}
      repoPath={repoPath}
      worktreeId={`github-pr:${repoId}:${prNumber}`}
      openSectionTitle={t('auto.components.GitHubItemDialog.85a2b66f54', 'Open files on GitHub')}
      fileTreeCollapsed={fileTreeCollapsed}
      allSectionsCollapsed={allSectionsCollapsed}
      sideBySide={sideBySide}
      setFileTreeCollapsed={setFileTreeCollapsed}
      setAllSectionsCollapsed={setAllSectionsCollapsed}
      setSideBySide={setSideBySide}
      entries={entries}
      sectionIndexByKey={sectionIndexByKey}
      activeTreeSectionKey={activeTreeSectionKey}
      viewedSectionKeys={viewedSectionKeys}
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
      openFilesOnGitHub={openFilesOnGitHub}
      renderViewedCheckbox={renderViewedCheckbox}
      handleAddLineComment={handleAddLineComment}
      getCommentableLineNumbers={getCommentableLineNumbers}
      setSectionHeights={setSectionHeights}
      setSections={setSections}
      modifiedEditorsRef={modifiedEditorsRef}
      handleSectionSaveRef={handleSectionSaveRef}
    />
  )
}
