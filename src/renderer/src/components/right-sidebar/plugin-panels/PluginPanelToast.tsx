import React, { useEffect, useLayoutEffect, useState } from 'react'
import { CircleCheckIcon, InfoIcon, OctagonXIcon, TriangleAlertIcon } from 'lucide-react'
import type { PanelToastTone } from '../../../../../shared/plugins/panel-toast'
import { usePluginPanelToastStore } from '@/store/plugins/panel-toast/panel-toast-store'
import { registerPanelToastInstance } from '@/store/plugins/panel-toast/panel-toast-live'
import { cn } from '@/lib/class-names'

const TONE_ICON = {
  neutral: InfoIcon,
  accent: InfoIcon,
  success: CircleCheckIcon,
  warning: TriangleAlertIcon,
  danger: OctagonXIcon
} as const

const TONE_TEXT_CLASS: Record<PanelToastTone, string> = {
  neutral: 'text-muted-foreground',
  accent: 'text-primary',
  success: 'text-status-success',
  warning: 'text-status-warning-text',
  danger: 'text-destructive'
}

/** A plugin's own transient notice: it sits over the top of that panel, never in the window stack. */
export function PluginPanelToast({
  tabKey,
  instanceId
}: {
  tabKey: string
  instanceId: string
}): React.JSX.Element | null {
  const toast = usePluginPanelToastStore((state) => state.toasts[tabKey])
  const dismiss = usePluginPanelToastStore((state) => state.dismiss)
  const [expiredId, setExpiredId] = useState<number | null>(null)

  useLayoutEffect(() => registerPanelToastInstance(tabKey, instanceId), [instanceId, tabKey])
  useEffect(
    () => () => {
      const current = usePluginPanelToastStore.getState().toasts[tabKey]
      if (current?.ownerInstanceId === instanceId) {
        dismiss(tabKey, current.id)
      }
    },
    [dismiss, instanceId, tabKey]
  )

  const current = toast !== undefined && toast.ownerInstanceId === instanceId

  useEffect(() => {
    if (!toast) {
      return
    }
    if (!current) {
      setExpiredId(toast.id)
      dismiss(tabKey, toast.id)
      return
    }
    const remaining = toast.expiresAt - Date.now()
    if (remaining <= 0) {
      setExpiredId(toast.id)
      dismiss(tabKey, toast.id)
      return
    }
    setExpiredId(null)
    const timer = setTimeout(() => dismiss(tabKey, toast.id), remaining)
    return () => {
      clearTimeout(timer)
    }
  }, [current, dismiss, tabKey, toast])

  if (!toast || expiredId === toast.id || !current) {
    return null
  }
  const tone = toast.tone ?? 'neutral'
  const Icon = TONE_ICON[tone]
  return (
    <div
      role="status"
      className="pointer-events-none absolute inset-x-2 top-2 z-20 flex items-start gap-2 rounded-md border border-(--notice-border) bg-(--notice-surface) px-3 py-2 text-xs text-popover-foreground shadow-notice motion-safe:animate-in motion-safe:fade-in-0"
    >
      <Icon aria-hidden className={cn('mt-0.5 size-3.5 shrink-0', TONE_TEXT_CLASS[tone])} />
      <div className="min-w-0 flex-1">
        <p className="font-medium break-words">{toast.title}</p>
        {toast.body ? (
          <p className="mt-0.5 break-words text-muted-foreground">{toast.body}</p>
        ) : null}
      </div>
    </div>
  )
}
