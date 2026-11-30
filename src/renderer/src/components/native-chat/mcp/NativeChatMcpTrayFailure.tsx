import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'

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
      className="scrollbar-sleek max-h-21 overflow-y-auto rounded-sm p-0.5 break-words text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div ref={content}>{message}</div>
    </div>
  )
}
