import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { removeDiffSectionMeasuredHeight } from '@/components/editor/diff/sections/diff-section-height-cache'
import {
  getPRFileContentsRenderLimit,
  getPRFileDiffResult
} from '@/components/github/pr-file-diff-mapping'
import {
  getStoredTextDiffContent,
  getStoredTextDiffResult
} from '@/components/editor/diff/large-files/large-diff-section-content'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import type { GitDiffResult } from '../../../../../shared/git/diff/git-diff-compare-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type {
  GitHubPRFile,
  GitHubPRFileContents
} from '../../../../../shared/github/pull-requests/pull-request-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { evictPRFileContentRequest, loadPRFileContents } from '../cache/file-content'

// Bound timeout-free local loads above the remote 30s deadline so wedged sections offer Retry while remote errors keep their own messages.
const PR_FILE_DIFF_LOAD_TIMEOUT_MS = 45_000

function rejectAfterLoadTimeout<T>(promise: Promise<T>, onTimeout: () => void): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | null = null
  return new Promise<T>((resolve, reject) => {
    timeout = setTimeout(() => {
      onTimeout()
      reject(
        new Error(
          translate(
            'auto.components.PullRequestPage.diffLoadTimedOut',
            'Timed out loading this diff.'
          )
        )
      )
    }, PR_FILE_DIFF_LOAD_TIMEOUT_MS)
    promise.then(resolve, reject)
  }).finally(() => {
    if (timeout) {
      clearTimeout(timeout)
    }
  })
}

export function usePRFileSectionLoader(args: {
  sectionsRef: MutableRefObject<DiffSection[]>
  loadedIndicesRef: MutableRefObject<Set<number>>
  loadingIndicesRef: MutableRefObject<Set<number>>
  /** Sections a Reload or expand click asked for: only their next load may start a stopped distro (E9). */
  wakeIndicesRef: MutableRefObject<Set<number>>
  generationRef: MutableRefObject<number>
  fileByPath: Map<string, GitHubPRFile>
  repoPath: string
  repoId: string
  sourceContext?: TaskSourceContext | null
  prNumber: number
  prRepo?: GitHubOwnerRepo | null
  headSha: string | undefined
  baseSha: string | undefined
  setSections: Dispatch<SetStateAction<DiffSection[]>>
  setSectionHeights: Dispatch<SetStateAction<Record<number, number>>>
}): {
  loadSection: (index: number) => void
  retrySection: (index: number) => void
  toggleSection: (index: number) => void
  setAllSectionsCollapsed: (collapsed: boolean) => void
} {
  const {
    sectionsRef,
    loadedIndicesRef,
    loadingIndicesRef,
    wakeIndicesRef,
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
    setSectionHeights
  } = args
  const loadSection = useCallback(
    (index: number) => {
      const section = sectionsRef.current[index]
      if (!section || section.collapsed) {
        return
      }
      if (loadedIndicesRef.current.has(index) || loadingIndicesRef.current.has(index)) {
        return
      }
      const file = fileByPath.get(section.path)
      if (!file) {
        return
      }
      const generation = generationRef.current
      loadingIndicesRef.current.add(index)
      const wakeWslDistro = wakeIndicesRef.current.delete(index)

      const load = async (): Promise<{
        result: GitDiffResult
        resultContents?: GitHubPRFileContents
        error?: string
      }> => {
        if (file.isBinary) {
          return {
            result: {
              kind: 'binary',
              originalContent: '',
              modifiedContent: '',
              originalIsBinary: true,
              modifiedIsBinary: true
            }
          }
        }
        if (!headSha || !baseSha) {
          return {
            result: {
              kind: 'text',
              originalContent: '',
              modifiedContent: '',
              originalIsBinary: false,
              modifiedIsBinary: false
            },
            error: translate(
              'auto.components.PullRequestPage.74660bd80b',
              'Diff unavailable because the PR commit SHAs are missing.'
            )
          }
        }
        const requestArgs = {
          repoPath,
          repoId,
          sourceContext,
          prNumber,
          prRepo,
          file,
          headSha,
          baseSha,
          ...(wakeWslDistro ? { wakeWslDistro: true } : {})
        }
        const contentsRequest = loadPRFileContents(requestArgs)
        const contents = await rejectAfterLoadTimeout(contentsRequest, () =>
          evictPRFileContentRequest(requestArgs, contentsRequest)
        )
        return { result: getPRFileDiffResult(contents), resultContents: contents }
      }

      load()
        .catch((error) => ({
          result: {
            kind: 'text',
            originalContent: '',
            modifiedContent: '',
            originalIsBinary: false,
            modifiedIsBinary: false
          } as GitDiffResult,
          resultContents: undefined,
          error:
            readIpcErrorDetail(error) ??
            translate('auto.components.PullRequestPage.4b8ae7303f', 'Failed to load diff.')
        }))
        .then(({ result, resultContents, error }) => {
          // Why: a generation bump already cleared the set, so a stale load must not evict the new entry.
          if (generationRef.current !== generation) {
            return
          }
          loadingIndicesRef.current.delete(index)
          const largeDiffRenderLimit =
            !error && result.kind === 'text' && resultContents
              ? getPRFileContentsRenderLimit(resultContents)
              : null
          const storedContent = getStoredTextDiffContent(result, largeDiffRenderLimit)
          const storedResult = getStoredTextDiffResult(result, largeDiffRenderLimit)
          loadedIndicesRef.current.add(index)
          setSections((prev) =>
            prev.map((current, currentIndex) =>
              currentIndex === index
                ? {
                    ...current,
                    diffResult: storedResult,
                    originalContent: storedContent.originalContent,
                    modifiedContent: storedContent.modifiedContent,
                    loading: false,
                    error,
                    largeDiffRenderLimit
                  }
                : current
            )
          )
        })
    },
    [
      baseSha,
      fileByPath,
      headSha,
      prNumber,
      prRepo,
      repoId,
      repoPath,
      sourceContext,
      generationRef,
      loadedIndicesRef,
      loadingIndicesRef,
      wakeIndicesRef,
      sectionsRef,
      setSections
    ]
  )

  const retrySection = useCallback(
    (index: number) => {
      loadedIndicesRef.current.delete(index)
      loadingIndicesRef.current.delete(index)
      wakeIndicesRef.current.add(index)
      setSectionHeights((prev) => removeDiffSectionMeasuredHeight(prev, index))
      setSections((prev) =>
        prev.map((section, sectionIndex) =>
          sectionIndex === index
            ? {
                ...section,
                diffResult: null,
                originalContent: '',
                modifiedContent: '',
                loading: true,
                error: undefined,
                largeDiffRenderLimit: null
              }
            : section
        )
      )
      loadSection(index)
    },
    [
      loadSection,
      loadedIndicesRef,
      loadingIndicesRef,
      wakeIndicesRef,
      setSectionHeights,
      setSections
    ]
  )

  const toggleSection = useCallback(
    (index: number) => {
      const shouldLoadAfterExpand = sectionsRef.current[index]?.collapsed ?? false
      // A loaded or loading section starts no load, so a mark would wait for a later passive one.
      if (
        shouldLoadAfterExpand &&
        !loadedIndicesRef.current.has(index) &&
        !loadingIndicesRef.current.has(index)
      ) {
        wakeIndicesRef.current.add(index)
      } else {
        wakeIndicesRef.current.delete(index)
      }
      setSections((prev) =>
        prev.map((section, sectionIndex) =>
          sectionIndex === index ? { ...section, collapsed: !section.collapsed } : section
        )
      )
      if (shouldLoadAfterExpand) {
        window.requestAnimationFrame(() => loadSection(index))
      }
    },
    [loadSection, loadedIndicesRef, loadingIndicesRef, wakeIndicesRef, sectionsRef, setSections]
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
      setSections((prev) => prev.map((section) => ({ ...section, collapsed })))
      if (!collapsed) {
        window.requestAnimationFrame(() => {
          sectionsRef.current.forEach((_, index) => loadSection(index))
        })
      }
    },
    [loadSection, loadedIndicesRef, loadingIndicesRef, wakeIndicesRef, sectionsRef, setSections]
  )

  return { loadSection, retrySection, toggleSection, setAllSectionsCollapsed }
}
