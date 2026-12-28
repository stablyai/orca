import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { i18n as diffMessages } from '@pierre/diffs'
import { createCombinedDiffLoadScheduler } from '@/components/editor/combined-diff/load-sections/combined-diff-load-scheduler'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { type ChangedFileDiff, loadChangedFileDiff } from './load-changed-file-diff'
import { changedFilesSource, type ChangedFile, type ChangedFilesTarget } from './open-changed-file'

/** Marks the pane's scroller, which files load relative to. */
export const CHANGES_SCROLLER = '[data-slot="changes-scroller"]'

type NearViewLoad = {
  /** Loads ahead of scrolling, even when the file is no longer near the view. */
  request: () => void
  stop: () => void
}

/** Runs a file's load once it nears the view, three at a time. */
function createNearViewLoads() {
  const loads = new Map<number, () => Promise<void>>()
  const near = new Set<number>()
  const ids = new Map<Element, number>()
  let nextId = 0
  let observer: IntersectionObserver | null = null
  const scheduler = createCombinedDiffLoadScheduler({
    loadSection: (id) => loads.get(id)?.() ?? Promise.resolve(),
    getRenderedIndices: () => near,
    maxConcurrent: 3
  })
  const onIntersect = (entries: IntersectionObserverEntry[]): void => {
    for (const { target, isIntersecting } of entries) {
      const id = ids.get(target)
      if (id !== undefined && isIntersecting) {
        near.add(id)
        scheduler.request(id, { viewportOnly: true })
      } else if (id !== undefined) {
        near.delete(id)
      }
    }
  }
  return {
    add(element: HTMLElement, root: Element | null, load: () => Promise<void>): NearViewLoad {
      const id = nextId++
      loads.set(id, load)
      ids.set(element, id)
      observer ??= new IntersectionObserver(onIntersect, { root, rootMargin: '900px 0px' })
      observer.observe(element)
      return {
        request: () => scheduler.request(id),
        stop: () => {
          loads.delete(id)
          near.delete(id)
          ids.delete(element)
          observer?.unobserve(element)
          if (loads.size === 0) {
            observer?.disconnect()
            observer = null
          }
        }
      }
    }
  }
}

export type ChangesInlineDiffs = {
  /** Names the commits compared; a new push starts every file over. */
  key: string
  loads: ReturnType<typeof createNearViewLoads>
  /** Null while waiting on a branch compare with no pull request fallback. */
  load:
    | ((
        file: ChangedFile,
        wakeWslDistro: boolean
      ) => Promise<ChangedFileDiff | { kind: 'waiting' }>)
    | null
}

export function useChangesInlineDiffs(
  target: ChangedFilesTarget | undefined
): ChangesInlineDiffs | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  useEffect(() => {
    const row = (count: number): string =>
      t('pullRequestSidebar.hiddenLines', '{{lines}} hidden lines', {
        count,
        lines: '#',
        defaultValue_one: '{{lines}} hidden line'
      })
    diffMessages.set({
      locale,
      messages: { unmodifiedLines: `{count, plural, one {${row(1)}} other {${row(2)}}}` }
    })
  }, [t, locale])

  const targetRef = useRef(target)
  useLayoutEffect(() => {
    targetRef.current = target
  }, [target])
  const { pullRequest, branchCompare } = target ?? {}
  const waiting = target !== undefined && changedFilesSource(target)?.kind === 'loading'
  const key = !target
    ? null
    : pullRequest
      ? `${pullRequest.prNumber}:${pullRequest.baseSha}:${pullRequest.headSha}`
      : `${branchCompare?.status}:${branchCompare?.mergeBase}:${branchCompare?.headOid}`
  return useMemo(
    () =>
      key === null
        ? null
        : {
            key,
            loads: createNearViewLoads(),
            load: waiting
              ? null
              : async (file, wakeWslDistro) => {
                  if (!targetRef.current) {
                    throw new Error('No review to read this file from.')
                  }
                  return loadChangedFileDiff(targetRef.current, file, wakeWslDistro)
                }
          },
    [key, waiting]
  )
}
