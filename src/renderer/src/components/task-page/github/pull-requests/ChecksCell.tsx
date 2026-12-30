import { getProviderChecksOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import React, { useRef, useEffect, useEffectEvent } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { CheckCircle2, AlertCircle, Clock3, Minus } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { getChecksPillTone, getChecksLabel } from '../../task-page-checks-pill'

const visibilityCallbacksByElement = new Map<Element, () => void>()
let sharedVisibilityObserver: IntersectionObserver | null = null

function disconnectSharedObserverIfIdle(): void {
  if (visibilityCallbacksByElement.size === 0 && sharedVisibilityObserver) {
    sharedVisibilityObserver.disconnect()
    sharedVisibilityObserver = null
  }
}

function getSharedVisibilityObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') {
    return null
  }
  if (!sharedVisibilityObserver) {
    sharedVisibilityObserver = new IntersectionObserver(
      (entries) => {
        const triggered: (() => void)[] = []
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue
          }
          const callback = visibilityCallbacksByElement.get(entry.target)
          if (!callback) {
            continue
          }
          visibilityCallbacksByElement.delete(entry.target)
          sharedVisibilityObserver?.unobserve(entry.target)
          triggered.push(callback)
        }
        disconnectSharedObserverIfIdle()
        let firstError: unknown
        let hasError = false
        for (const callback of triggered) {
          try {
            callback()
          } catch (error) {
            if (!hasError) {
              hasError = true
              firstError = error
            }
          }
        }
        if (hasError) {
          throw firstError
        }
      },
      {
        rootMargin: '160px 0px'
      }
    )
  }
  return sharedVisibilityObserver
}

/** Shares one IntersectionObserver across PR check cells and disconnects it when idle. */
function observeCheckCellVisibility(element: Element, onVisible: () => void): () => void {
  const observer = getSharedVisibilityObserver()
  if (!observer) {
    return () => {}
  }
  visibilityCallbacksByElement.set(element, onVisible)
  observer.observe(element)
  return () => {
    visibilityCallbacksByElement.delete(element)
    sharedVisibilityObserver?.unobserve(element)
    disconnectSharedObserverIfIdle()
  }
}

export function PRChecksCell({
  item,
  onOpen,
  onLoadChecks
}: {
  item: GitHubWorkItem
  onOpen: () => void
  onLoadChecks: (item: GitHubWorkItem) => void
}): React.JSX.Element {
  const t = useTranslate()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const needsChecks = item.type === 'pr' && !item.checksSummary
  const loadChecksForVisibleCell = useEffectEvent(() => {
    onLoadChecks(item)
  })
  useEffect(() => {
    if (!needsChecks) {
      return
    }
    const node = triggerRef.current
    if (!node) {
      return
    }
    return observeCheckCellVisibility(node, loadChecksForVisibleCell)
  }, [
    item.headSha,
    item.id,
    item.prRepo?.host,
    item.prRepo?.owner,
    item.prRepo?.repo,
    item.repoId,
    needsChecks,
    onLoadChecks
  ])
  if (item.type !== 'pr') {
    return (
      <span className="text-[11px] text-muted-foreground">
        {t('auto.components.TaskPage.b1eaa18ace', 'Issue')}
      </span>
    )
  }
  const requestLoadChecks = (): void => {
    onLoadChecks(item)
  }
  const outcome = getProviderChecksOutcome(item.checksSummary)
  const Icon =
    outcome === 'success'
      ? CheckCircle2
      : outcome === 'failure'
        ? AlertCircle
        : outcome === 'pending'
          ? Clock3
          : Minus
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          onFocus={requestLoadChecks}
          onMouseEnter={requestLoadChecks}
          onClick={(event) => {
            event.stopPropagation()
            requestLoadChecks()
            onOpen()
          }}
          className={cn(
            'inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition hover:brightness-110',
            getChecksPillTone(item)
          )}
        >
          <Icon className="size-3" />
          <span className="truncate">{getChecksLabel(item, t)}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {t('auto.components.TaskPage.995dd6af9b', 'Open PR checks')}
      </TooltipContent>
    </Tooltip>
  )
}
