import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AppStoreActions } from '@/store/actions'
import { resolveEmptyPageOutcome } from '#shared/work-items/work-item-empty-page'

type NumberedResult = NonNullable<Awaited<ReturnType<AppStoreActions['fetchWorkItemsNextPage']>>>

export function classifyGitHubNumberedPage(result: NumberedResult, target: number) {
  const { items, failedCount, errorTypes } = result
  if (items.length === 0) {
    return resolveEmptyPageOutcome({ target, failedCount, errorTypes, countedTotalPages: null })
      .reason
  }
  // A sibling repository may still have rows, even when another proves its search window ended.
  return failedCount > 0 || errorTypes.length > 0 ? 'partial' : 'loaded'
}

export function updateGitHubIncompletePages(
  previous: ReadonlySet<number>,
  page: number,
  incomplete: boolean
): ReadonlySet<number> {
  if (previous.has(page) === incomplete) {
    return previous
  }
  const next = new Set(previous)
  if (incomplete) {
    next.add(page)
  } else {
    next.delete(page)
  }
  return next
}

export function showGitHubNumberedPageFailure(target: number): void {
  toast.error(
    translate(
      'auto.components.TaskPage.loadPageFailed',
      'Page {{value0}} could not be loaded from GitHub.',
      { value0: String(target + 1) }
    ),
    { id: 'work-items-page-load-failed' }
  )
}
