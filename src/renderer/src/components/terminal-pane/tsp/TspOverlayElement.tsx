// `overlay`: a sheet in the layer region with an optional title row (`head`, `meta`, `end` child) and `foot` child.
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readBoolean,
  readEnum,
  readNumber,
  readString,
  readText
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { TspNodeView } from './TspNodeView'
import { TspRichText } from './TspRichText'
import { readTspNodeAction, useTspRunAction } from './tsp-click-action'
import { useTspRenderContext } from './tsp-render-context'
import { TspLayerSheet, type TspSheetAnchor, type TspSheetSize } from './TspLayerSheet'
import { TspNamedIcon } from './tsp-named-icon'

const ANCHORS = ['center', 'top', 'bottom'] as const
// Kinds that draw their own sheet chrome edge to edge.
const SHEET_KINDS: Readonly<Record<string, true>> = { picker: true, prefs: true }
const SIZES = ['sm', 'md', 'lg', 'full'] as const

export function readTspSheetAnchor(value: unknown): TspSheetAnchor | undefined {
  const named = ANCHORS.find((anchor) => anchor === value)
  if (named) {
    return named
  }
  if (!isTspRecord(value)) {
    return undefined
  }
  if (typeof value.caret === 'string') {
    return { type: 'caret', editorId: value.caret }
  }
  if (typeof value.node === 'string') {
    return { type: 'node', id: value.node, side: value.side === 'above' ? 'above' : 'below' }
  }
  return undefined
}

function readSize(node: TspDocNode): TspSheetSize {
  const fraction = readNumber(node.props, 'size')
  return fraction !== undefined && fraction > 0 && fraction <= 1
    ? fraction
    : (readEnum(node.props, 'size', SIZES) ?? 'md')
}

export function TspOverlayElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const { props } = node
  const runAction = useTspRunAction(node)
  const { document } = useTspRenderContext()
  const outside = readTspNodeAction(node, 'outside')
  const head = readText(props, 'head')
  const meta = readText(props, 'meta')
  const icon = readString(props, 'icon')
  const endId = readString(props, 'end')
  const footId = readString(props, 'foot')
  const side = readEnum(props, 'side', ['left', 'right', 'bottom'] as const)
  const anchor = readTspSheetAnchor(props.anchor) ?? (side ? 'bottom' : 'center')
  const body = node.children.filter((id) => id !== endId && id !== footId)
  const hasHead = head.length > 0 || endId !== undefined
  const bare = body.length === 1 && SHEET_KINDS[document.getNode(body[0])?.kind ?? ''] === true
  const label = readString(props, 'aria') ?? head.map((span) => span.t).join('')

  return (
    <TspLayerSheet
      nodeId={node.id}
      kind="overlay"
      anchor={anchor}
      size={readSize(node)}
      side={readEnum(props, 'anchor', ANCHORS) ? undefined : side}
      modal={readBoolean(props, 'modal') === true}
      label={label || undefined}
      onOutside={outside ? () => runAction(outside) : undefined}
      // Caret popups (completions) hug their content instead of taking a sheet width.
      className={cn(typeof anchor === 'object' && anchor.type === 'caret' && 'w-auto min-w-56')}
    >
      {hasHead ? (
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3.5">
          {icon ? <TspNamedIcon name={icon} className="size-4 text-muted-foreground" /> : null}
          <TspRichText spans={head} className="truncate text-sm font-semibold" />
          {meta.length > 0 ? (
            <TspRichText spans={meta} className="truncate text-xs text-muted-foreground" />
          ) : null}
          <span className="flex-1" />
          {endId ? <TspNodeView id={endId} /> : null}
        </div>
      ) : null}
      <div
        className={cn(
          'scrollbar-sleek flex min-h-0 flex-1 flex-col overflow-y-auto',
          !bare && 'gap-2 px-3.5 py-3'
        )}
      >
        {body.map((id) => (
          <TspNodeView key={id} id={id} />
        ))}
      </div>
      {footId ? (
        <div className="flex shrink-0 items-center gap-2 border-t border-border px-3.5 py-2">
          <TspNodeView id={footId} />
        </div>
      ) : null}
    </TspLayerSheet>
  )
}
