import type { FolderReview } from '../folders/bot-folder-attention'
import { useCallback, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { useAppStateView, type AppStateView } from '@/store/retained-views/app-state-view'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { selectActivityInboxEnabled } from '@/lib/activity-center-enabled'
import { appStoreActions } from '@/store/actions'

export type ReviewScope = 'folder' | 'pins' | 'bot'

export function useReviewFolder(onOpen: () => void) {
  const view = useAppStateView()
  const t = useTranslate()
  const active = useRef<AbortController | null>(null)
  const last = useRef<string | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  return useCallback(
    async (review: FolderReview, scope: ReviewScope = 'folder') => {
      active.current?.abort()
      const request = new AbortController()
      active.current = request
      const key = await reviewDecisions(review, view, onOpen, t, request, scope, last.current)
      if (active.current !== request) {
        return
      }
      active.current = null
      if (key !== undefined) {
        last.current = key
      }
    },
    [view, onOpen, t]
  )
}

async function reviewDecisions(
  review: FolderReview,
  view: AppStateView,
  onOpen: () => void,
  t: Translate,
  request: AbortController,
  scope: ReviewScope,
  last: string | null
): Promise<string | null | undefined> {
  const { signal } = request
  const cancel = () => request.abort()
  window.addEventListener('pointerdown', cancel, { capture: true, signal })
  window.addEventListener('keydown', cancel, { capture: true, signal })
  try {
    const { folderDecisions } = await import('./review-bot-folder')
    if (signal.aborted) {
      return
    }
    const { decisions, incomplete } = await folderDecisions(review, view, signal)
    if (signal.aborted) {
      return
    }
    const previous = decisions.findIndex((d) => d.key === last)
    const next = decisions[previous + 1] ?? decisions[0]
    const opened = await next?.open()
    if (signal.aborted) {
      return
    }
    if (opened) {
      onOpen()
    }
    const isLast =
      scope === 'bot'
        ? decisions.length > 1 && next === decisions.at(-1)
        : next === decisions.at(-1)
    if (incomplete || !next || !opened || isLast) {
      const state = view.getState()
      toast.info(
        incomplete
          ? t('bots.folders.incomplete', 'Some pending decisions could not be loaded.')
          : next && !opened
            ? t('bots.folders.openFailed', 'Could not open this decision.')
            : next
              ? scope === 'folder'
                ? t('bots.folders.last', 'Last decision in this folder')
                : t('bots.pins.last', 'Last pending decision')
              : t('bots.folders.unavailable', 'No pending decisions available.'),
        {
          action:
            state.settings?.experimentalUnifiedSidebar !== true || selectActivityInboxEnabled(state)
              ? {
                  label: t('bots.folders.activity', 'View activity'),
                  onClick: () => appStoreActions.setSidebarBody('agents')
                }
              : undefined
        }
      )
    }
    if ((next && !opened) || (!next && incomplete)) {
      return undefined
    }
    return next?.key ?? null
  } catch {
    if (!signal.aborted) {
      toast.error(t('bots.folders.loadFailed', 'Could not load pending decisions.'))
    }
    return undefined
  } finally {
    request.abort()
  }
}
