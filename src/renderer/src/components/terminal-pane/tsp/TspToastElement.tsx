// `toast`: a transient notice card; its button sends `action` and takes it down, `ttl` hides it.
import { useEffect, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import type { TspTone } from '../../../../../shared/tsp/tsp-prop-readers'
import { readNumber, readString, readTone } from '../../../../../shared/tsp/tsp-prop-readers'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { keepTerminalFocus, readTspNodeAction, useTspRunAction } from './tsp-click-action'
import { useTspLayerPlacement } from './tsp-layer-placement'
import { useTspRenderContext } from './tsp-render-context'
import { TSP_TONE_TEXT_CLASS } from './tsp-tone-classes'

const TONE_ICON: Partial<Record<TspTone, typeof Info>> = {
  success: CircleCheck,
  warning: TriangleAlert,
  error: CircleAlert,
  info: Info
}

/** `undo` → `Undo`, `open-log` → `Open log`. */
function actionLabel(act: string): string {
  const words = act.replace(/[-_.=]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function TspToastElement({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const ttl = readNumber(node.props, 'ttl')

  useEffect(() => {
    if (ttl === undefined || ttl <= 0) {
      return
    }
    const remaining = node.receivedAt + ttl - Date.now()
    const timer = window.setTimeout(() => setDismissedAt(node.receivedAt), Math.max(0, remaining))
    return () => window.clearTimeout(timer)
  }, [ttl, node.receivedAt])

  // A re-sent toast (new `receivedAt`) shows again, as a fresh card that places itself anew.
  if (dismissedAt === node.receivedAt) {
    return null
  }
  return <ToastCard node={node} onDismiss={() => setDismissedAt(node.receivedAt)} />
}

function ToastCard({
  node,
  onDismiss
}: {
  node: TspDocNode
  onDismiss: () => void
}): React.JSX.Element {
  const { props } = node
  const { document } = useTspRenderContext()
  const runAction = useTspRunAction(node)
  const text = readString(props, 'text') ?? ''
  const sub = readString(props, 'sub')
  const action = readString(props, 'action')
  const click = readTspNodeAction(node, 'click')
  const tone = readTone(props)
  const Icon = tone ? TONE_ICON[tone] : undefined
  const inLayer = node.parent !== null && node.parent === document.getRegionId('layer')
  const rootRef = useRef<HTMLDivElement>(null)
  // A layer toast floats above the composer, like Orca's own notices above the status bar.
  const placement = useTspLayerPlacement(rootRef, inLayer ? { type: 'dock' } : undefined)
  return (
    <div
      ref={rootRef}
      role="status"
      data-tsp-id={node.id}
      data-tsp-kind="toast"
      title={readString(props, 'title')}
      className={cn(
        'flex max-w-[min(26rem,calc(100%-1.5rem))] items-start gap-2.5 rounded-lg border border-[var(--notice-border)] bg-[var(--notice-surface)] px-3 py-2.5 text-sm text-popover-foreground shadow-notice',
        inLayer && 'absolute right-3 bottom-3',
        click && 'cursor-pointer'
      )}
      style={placement?.bottom !== undefined ? { bottom: placement.bottom + 12 } : undefined}
      onMouseDown={keepTerminalFocus}
      onClick={click ? () => runAction(click) : undefined}
    >
      {Icon && tone ? (
        <Icon className={cn('mt-0.5 size-4 shrink-0', TSP_TONE_TEXT_CLASS[tone])} />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="break-words">{text}</span>
        {sub ? <span className="text-xs break-words text-muted-foreground">{sub}</span> : null}
      </div>
      {action ? (
        <Button
          size="xs"
          variant="outline"
          className="-my-0.5 shrink-0"
          onMouseDown={keepTerminalFocus}
          onClick={(event) => {
            event.stopPropagation()
            onDismiss()
            runAction(action)
          }}
        >
          {readString(props, 'label') ?? actionLabel(action)}
        </Button>
      ) : null}
    </div>
  )
}
