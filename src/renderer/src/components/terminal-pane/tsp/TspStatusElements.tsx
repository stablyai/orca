// `status` bar and its `seg` segments: left segments lead, `side:"right"` ones trail; low priorities give way first.
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readBoolean,
  readEnum,
  readNumber,
  readString,
  readText,
  readTone
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { TspChildren } from './TspNodeView'
import { TspRichText } from './TspRichText'
import { keepTerminalFocus, readTspNodeAction, useTspRunAction } from './tsp-click-action'
import { tspComposerPartClass } from './tsp-composer-part-classes'
import { TspNamedIcon } from './tsp-named-icon'
import { tspBoxStyle } from './tsp-layout-styles'
import { TSP_TONE_TEXT_CLASS } from './tsp-tone-classes'

export function TspStatusElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const transparent = readBoolean(node.props, 'transparent') === true
  return (
    <div
      role="group"
      aria-label={readString(node.props, 'aria')}
      data-tsp-id={node.id}
      data-tsp-kind="status"
      style={tspBoxStyle(node.props)}
      className={cn(
        'flex min-h-6 min-w-0 items-center gap-x-3 overflow-hidden text-xs whitespace-nowrap text-muted-foreground',
        !transparent && 'px-1.5',
        tspComposerPartClass(node)
      )}
    >
      <TspChildren node={node} />
      {/* Splits left from right segments (`order` keeps program order within each side). */}
      <span aria-hidden className="order-1 flex-1" />
    </div>
  )
}

export function TspSegElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const { props } = node
  const runAction = useTspRunAction(node)
  const click = readTspNodeAction(node, 'click')
  const tone = readTone(props)
  const icon = readString(props, 'icon')
  const spans = readText(props, 'spans')
  const text = spans.length > 0 ? spans : readText(props, 'text')
  const right = readEnum(props, 'side', ['left', 'right'] as const) === 'right'
  const priority = Math.max(0, readNumber(props, 'priority') ?? 0)
  const content = (
    <>
      {icon ? <TspNamedIcon name={icon} className="size-3.5 shrink-0" /> : null}
      {text.length > 0 ? (
        <TspRichText spans={text} className="min-w-0 truncate whitespace-pre" />
      ) : null}
      <TspChildren node={node} />
    </>
  )
  const className = cn(
    'flex min-w-0 items-center gap-1',
    right && 'order-2',
    tone && TSP_TONE_TEXT_CLASS[tone],
    click &&
      '-mx-1 cursor-pointer rounded-md px-1 py-0.5 transition-colors hover:bg-accent hover:text-accent-foreground'
  )
  // Higher priorities shrink slower, so the least important segment gives way first.
  const style = { flexShrink: 1 / (1 + priority), ...tspBoxStyle(props) }
  const title = readString(props, 'title')
  const aria = readString(props, 'aria')
  if (click) {
    return (
      <button
        type="button"
        data-tsp-id={node.id}
        data-tsp-kind="seg"
        className={className}
        style={style}
        title={title}
        aria-label={aria}
        onMouseDown={keepTerminalFocus}
        onClick={() => runAction(click)}
      >
        {content}
      </button>
    )
  }
  return (
    <span
      data-tsp-id={node.id}
      data-tsp-kind="seg"
      className={className}
      style={style}
      title={title}
      aria-label={aria}
    >
      {content}
    </span>
  )
}
