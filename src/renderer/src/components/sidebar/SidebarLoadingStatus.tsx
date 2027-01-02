import React, { createContext, useCallback, useContext, useState } from 'react'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'

export function SidebarLoadingStatus({
  section,
  delayMs: initialDelayMs
}: {
  section: 'activity' | 'workspaces' | 'bots' | 'threads'
  delayMs?: number
}): React.JSX.Element {
  const t = useTranslate()
  // Startup may finish while the same loading status is still mounted.
  const [delayMs] = useState(initialDelayMs)
  const label =
    section === 'activity'
      ? t('sidebar.loadingActivity', 'Loading activity…')
      : section === 'bots'
        ? t('sidebar.loadingBots', 'Loading bots…')
        : section === 'threads'
          ? t('sidebar.loadingThreads', 'Loading threads…')
          : t('sidebar.startupWorktreeRefresh.loading', 'Loading workspaces…')
  return (
    <DelayedLoadingStatus sweep label={label} delayMs={delayMs} className="mx-4 my-2 empty:my-0" />
  )
}

const LoadingRef = createContext<React.RefCallback<HTMLDivElement> | null>(null)

// Ref detach and attach share a commit, so a handoff between fallbacks keeps the live region mounted.
export function SidebarLoadingBoundary({
  section,
  children
}: {
  section: 'activity' | 'bots' | 'threads'
  children: React.ReactNode
}): React.JSX.Element {
  const [pending, setPending] = useState(0)
  const track = useCallback((node: HTMLDivElement | null) => {
    if (!node) {
      return
    }
    setPending((count) => count + 1)
    return () => setPending((count) => count - 1)
  }, [])
  return (
    <LoadingRef.Provider value={track}>
      {pending > 0 && <SidebarLoadingStatus section={section} />}
      {children}
    </LoadingRef.Provider>
  )
}

export function LoadingMarker({ active = true }: { active?: boolean }): React.JSX.Element {
  const ref = useContext(LoadingRef)
  return <div ref={active ? ref : null} hidden />
}

// A virtual row can leave overscan while its shared import is still outstanding.
export function useLoadingPlaceholder(
  getPending?: () => Promise<unknown> | null
): React.RefCallback<HTMLDivElement> {
  const track = useContext(LoadingRef)
  const release = React.useRef<(() => void) | null>(null)
  React.useLayoutEffect(() => () => release.current?.(), [getPending, track])
  return useCallback(
    (node) => {
      if (!node || !track || release.current) {
        return
      }
      const pending = getPending?.()
      if (!pending) {
        return
      }
      const done = track(node)
      const finish = () => {
        if (release.current === finish) {
          release.current = null
          done?.()
        }
      }
      release.current = finish
      void pending.then(finish, finish)
    },
    [getPending, track]
  )
}
