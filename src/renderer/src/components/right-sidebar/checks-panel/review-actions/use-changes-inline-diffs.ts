import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { i18n as diffMessages } from '@pierre/diffs'
import { createCombinedDiffLoadScheduler } from '@/components/editor/combined-diff/load-sections/combined-diff-load-scheduler'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { gitDiffEncodingFromSettings } from '@/runtime/source-control/git/runtime-git-diff-client'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { gitDiffEncodingKey } from '#shared/git/diff/git-diff-encoding'
import { type ChangedFileDiff, loadChangedFileDiff } from './load-changed-file-diff'
import {
  type ChangedFile,
  type ChangedFilesTarget,
  changedFilesSourceKey
} from './open-changed-file'

/** Marks the pane's scroller, which files load relative to. */
export const CHANGES_SCROLLER = '[data-slot="changes-scroller"]'

type NearViewLoad = {
  /** Loads ahead of scrolling, even when the file is no longer near the view. */
  request: () => void
  stop: () => void
}

/** Runs a file's load once it nears the view, three at a time. */
export function createNearViewLoads() {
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
  /** Names the source, commits and encoding read; a change starts every file over. */
  key: string
  loads: ReturnType<typeof createNearViewLoads>
  /** Answers waiting on a branch compare with no pull request fallback; its result changes the key. */
  load: (
    file: ChangedFile,
    wakeWslDistro: boolean
  ) => Promise<ChangedFileDiff | { kind: 'waiting' }>
}

export function useChangesInlineDiffs(
  target: ChangedFilesTarget | undefined
): ChangesInlineDiffs | null {
  const t = useTranslate()
  useEffect(() => {
    const locale = getIntlLocaleForCopy('pullRequestSidebar.hiddenLines_other')
    const row = (count: number): string =>
      t('pullRequestSidebar.hiddenLines', '{{lines}} hidden lines', {
        count,
        replace: { count: '#', lines: '#' },
        defaultValue_one: '{{lines}} hidden line'
      }).replace(/[{}]/g, '') // A stray brace makes the library throw.
    const rules = new Intl.PluralRules(locale) // Only fractions, hence halves, reach Russian's `other`.
    const forms = new Map(Array.from({ length: 201 }, (_, i) => [rules.select(i / 2), row(i / 2)]))
    const unmodifiedLines = `{count, plural, ${[...forms].map(([form, text]) => `${form} {${text}}`).join(' ')}}`
    diffMessages.set({ locale, messages: { unmodifiedLines } })
  }, [t])

  const targetRef = useRef(target)
  useLayoutEffect(() => {
    targetRef.current = target
  }, [target])
  // Kept across pushes, so reads a push left running still count toward the three.
  const [loads] = useState(createNearViewLoads)
  const encodingKey = useAppStoreFields(['settings'], ({ settings }) =>
    gitDiffEncodingKey(gitDiffEncodingFromSettings(settings))
  )
  const key = target ? `${changedFilesSourceKey(target)}:${encodingKey}` : null
  return useMemo(
    () =>
      key === null
        ? null
        : {
            key,
            loads,
            load: async (file, wakeWslDistro) => {
              if (!targetRef.current) {
                throw new Error('No review to read this file from.')
              }
              return loadChangedFileDiff(targetRef.current, file, wakeWslDistro)
            }
          },
    [key, loads]
  )
}
