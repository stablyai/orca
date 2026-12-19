import type { FolderReview } from './bot-folder-attention'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { useAppStateView } from '@/store/retained-views/app-state-view'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

export function useReviewFolder(onOpen: () => void) {
  const view = useAppStateView()
  const t = useTranslate()
  const active = useRef<AbortController | null>(null)
  const last = useRef<string | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  return async (review: FolderReview) => {
    active.current?.abort()
    const request = new AbortController()
    active.current = request
    const { signal } = request
    const cancel = () => request.abort()
    window.addEventListener('pointerdown', cancel, { capture: true, signal })
    window.addEventListener('keydown', cancel, { capture: true, signal })
    try {
      const { folderDecisions } = await import('./review-bot-folder')
      if (signal.aborted) {
        return
      }
      const decisions = await folderDecisions(review, view, onOpen, signal)
      if (signal.aborted) {
        return
      }
      const previous = decisions.findIndex((d) => d.key === last.current)
      const next = decisions[previous + 1] ?? decisions[0]
      await next?.open()
      if (signal.aborted) {
        return
      }
      last.current = next?.key ?? null
      if (!next || next === decisions.at(-1)) {
        toast.info(
          next
            ? t('bots.folders.last', 'Last decision in this folder')
            : t('bots.folders.unavailable', 'No pending decisions available.'),
          {
            action: {
              label: t('bots.folders.activity', 'View activity'),
              onClick: () => appStoreActions.setSidebarBody('agents')
            }
          }
        )
      }
    } catch {
      if (!signal.aborted) {
        toast.error(t('bots.folders.loadFailed', 'Could not load pending decisions.'))
      }
    } finally {
      request.abort()
    }
  }
}
