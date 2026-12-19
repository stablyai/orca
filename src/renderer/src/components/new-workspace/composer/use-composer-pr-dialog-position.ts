import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { resolveGitHubWorkItemIdentity } from '../../../../../shared/new-workspace/github-work-item-identity'

export function useComposerPrDialogPosition(
  composerRef: RefObject<HTMLDivElement | null> | undefined,
  active: boolean,
  sourceUrl: string | undefined,
  onSelect: (item: GitHubWorkItem) => void
): (item: GitHubWorkItem) => void {
  const pendingTop = useRef<{ url: string; fraction: number } | null>(null)
  const select = useCallback(
    (item: GitHubWorkItem): void => {
      if (resolveGitHubWorkItemIdentity(item).type === 'pr') {
        const dialog = composerRef?.current?.closest<HTMLElement>('[data-slot="dialog-content"]')
        const view = dialog?.ownerDocument.defaultView
        if (dialog && view) {
          pendingTop.current = {
            url: item.url,
            fraction: Math.max(0, dialog.getBoundingClientRect().top) / view.innerHeight
          }
        }
      }
      onSelect(item)
    },
    [composerRef, onSelect]
  )
  useLayoutEffect(() => {
    const prepared = pendingTop.current
    pendingTop.current = null
    const dialog = active
      ? composerRef?.current?.closest<HTMLElement>('[data-slot="dialog-content"]')
      : null
    const view = dialog?.ownerDocument.defaultView
    if (!dialog || !view) {
      return
    }
    const previous = {
      top: dialog.style.top,
      translate: dialog.style.translate,
      maxHeight: dialog.style.maxHeight,
      transitionProperty: dialog.style.transitionProperty
    }
    const topFraction =
      prepared && prepared.url === sourceUrl
        ? prepared.fraction
        : Math.max(0, dialog.getBoundingClientRect().top) / view.innerHeight
    dialog.style.transitionProperty = 'opacity, transform'
    // Keep the matched composer's top in place while its settings grow downward.
    const position = (): void => {
      const top = topFraction * view.innerHeight
      dialog.style.top = `${top}px`
      dialog.style.translate = '-50% 0'
      dialog.style.maxHeight = `min(720px, calc(100dvh - ${top}px - 1.5rem))`
    }
    position()
    view.addEventListener('resize', position)
    return () => {
      view.removeEventListener('resize', position)
      dialog.style.top = previous.top
      dialog.style.translate = previous.translate
      dialog.style.maxHeight = previous.maxHeight
      // Commit the restored geometry before re-enabling the caller's transitions.
      dialog.getBoundingClientRect()
      dialog.style.transitionProperty = previous.transitionProperty
    }
  }, [active, composerRef, sourceUrl])
  return select
}
