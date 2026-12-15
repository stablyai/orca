import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'

export function McpTrayFailureAnnouncement({ title }: { title: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="sr-only">
      {title} · {t('components.native-chat.mcp.readFailed', 'Couldn’t load')}
    </span>
  )
}

export function McpTrayStaticFailure(): React.JSX.Element {
  return <McpTrayFailureStatus hasDetails={false} open={false} detailsId="" onToggle={() => {}} />
}

export function McpTrayLiveStatus({
  failed,
  hasDetails,
  title,
  children
}: {
  failed: boolean
  hasDetails: boolean
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="inline" aria-live="polite">
      {failed ? (
        hasDetails ? (
          <McpTrayFailureAnnouncement title={title} />
        ) : (
          <McpTrayStaticFailure />
        )
      ) : (
        children
      )}
    </div>
  )
}

export function McpTrayFailureStatus({
  hasDetails,
  open,
  detailsId,
  onToggle
}: {
  hasDetails: boolean
  open: boolean
  detailsId: string
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = (
    <>
      <span className="mr-1 inline-block size-1.5 rounded-full bg-chat-warning" aria-hidden />
      {t('components.native-chat.mcp.readFailed', 'Couldn’t load')}
    </>
  )
  if (!hasDetails) {
    return <span className="text-muted-foreground">{label}</span>
  }
  return (
    <button
      type="button"
      className="inline rounded-sm break-words text-left text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-expanded={open}
      aria-controls={detailsId}
      onClick={onToggle}
    >
      {label}
      <span aria-hidden>
        {'\u00a0'}
        {open ? '▴' : '▾'}
      </span>
    </button>
  )
}

export function NativeChatMcpTrayFailure({ message }: { message: string }): React.JSX.Element {
  const t = useTranslate()
  const region = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [overflows, setOverflows] = useState(false)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    const node = region.current
    const text = content.current
    if (!node || !text) {
      return
    }
    const measure = (): void => setOverflows(node.scrollHeight > node.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    observer.observe(text)
    return () => observer.disconnect()
  }, [message])
  return (
    <div
      ref={region}
      role={overflows || focused ? 'region' : undefined}
      aria-label={
        overflows || focused
          ? t('auto.components.sidebar.AutoRenameFailedDialog.74fc00776f', 'Error details')
          : undefined
      }
      tabIndex={overflows || focused ? 0 : undefined}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      className="scrollbar-sleek max-h-22 overflow-y-auto px-3 pb-2 break-words text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div ref={content}>{message}</div>
    </div>
  )
}
