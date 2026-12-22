import { createContext, useContext, useMemo, useRef } from 'react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readBoolean,
  readNumber,
  readString,
  readStringArray,
  readText,
  readTone
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { TspChildren } from './TspNodeView'
import { TspPickerKeys } from './TspPickerChrome'
import { TspRichText } from './TspRichText'
import { keepTerminalFocus } from './tsp-click-action'
import { tspBoxStyle } from './tsp-layout-styles'
import { TspNamedIcon } from './tsp-named-icon'
import { useTspDispatch, useTspRenderContext } from './tsp-render-context'
import { TSP_TONE_TEXT_CLASS } from './tsp-tone-classes'

/** A double-click right after a click-activate is the same gesture: one `activate`. */
const DOUBLE_ACTIVATE_MS = 500
/** Row pitch the `max` line budget counts in. */
const ROW_REM = 1.75

type ListState = {
  id: string
  selected: string | null
  /** Records a click on `item`; true when it was also the last row clicked. */
  noteClick: (item: string) => boolean
  noteActivate: (item: string) => void
  /** `item` was just activated by a click: its own double-click is the same gesture. */
  activatedRecently: (item: string) => boolean
  /** Some item has an icon: every item keeps the icon column so labels line up. */
  iconColumn: boolean
}

const TspListContext = createContext<ListState | null>(null)

function readMaxRows(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  return isTspRecord(value) ? readNumber(value, 'lines') : undefined
}

/** Selectable rows: a click sends `select`; clicking the selected or last-clicked row, or a double-click, sends `activate`. */
export function TspListElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const selected = readString(node.props, 'selected') ?? null
  const lastClicked = useRef<string | null>(null)
  const lastActivated = useRef<{ item: string; at: number } | null>(null)
  const { document } = useTspRenderContext()
  const iconColumn = node.children.some(
    (id) => typeof document.getNode(id)?.props.icon === 'string'
  )
  const state = useMemo<ListState>(
    () => ({
      id: node.id,
      selected,
      noteClick: (item) => {
        const again = lastClicked.current === item
        lastClicked.current = item
        return again
      },
      noteActivate: (item) => {
        lastActivated.current = { item, at: Date.now() }
      },
      activatedRecently: (item) => {
        const last = lastActivated.current
        return last !== null && last.item === item && Date.now() - last.at <= DOUBLE_ACTIVATE_MS
      },
      iconColumn
    }),
    [node.id, selected, iconColumn]
  )
  const maxRows = readMaxRows(node.props.max)
  const empty = readText(node.props, 'empty')
  return (
    <TspListContext value={state}>
      <div
        role="listbox"
        data-tsp-id={node.id}
        data-tsp-kind="list"
        aria-label={readString(node.props, 'aria')}
        style={{
          ...tspBoxStyle(node.props),
          ...(maxRows !== undefined ? { maxHeight: `${maxRows * ROW_REM}rem` } : {})
        }}
        className={cn(
          'flex min-w-0 flex-col',
          maxRows !== undefined && 'overflow-y-auto scrollbar-sleek'
        )}
      >
        {node.children.length === 0 && empty.length > 0 ? (
          <div className="px-2 py-1.5 text-sm text-muted-foreground">
            <TspRichText spans={empty} />
          </div>
        ) : (
          <TspChildren node={node} />
        )}
      </div>
    </TspListContext>
  )
}

export function TspItemElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const list = useContext(TspListContext)
  const dispatch = useTspDispatch()
  const { props } = node
  const label = readText(props, 'label')
  const detail = readText(props, 'detail')
  const value = readText(props, 'value')
  const icon = readString(props, 'icon')
  const hint = readStringArray(props, 'hint')
  const tone = readTone(props)
  const disabled = readBoolean(props, 'disabled') === true
  const key = readString(props, 'key')
  const selected =
    list !== null && (list.selected === node.id || (key !== undefined && list.selected === key))

  const activate = (): void => {
    if (!list) {
      return
    }
    list.noteActivate(node.id)
    dispatch({ ev: 'activate', id: list.id, item: node.id })
  }
  const onClick = (event: React.MouseEvent): void => {
    // The second click of a double-click is the dblclick's to handle.
    if (!list || disabled || event.detail > 1) {
      return
    }
    const clickedBefore = list.noteClick(node.id)
    if (selected || clickedBefore) {
      activate()
    } else {
      dispatch({ ev: 'select', id: list.id, item: node.id })
    }
  }
  const onDoubleClick = (): void => {
    if (!list || disabled) {
      return
    }
    if (!list.activatedRecently(node.id)) {
      activate()
    }
  }
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      data-tsp-id={node.id}
      data-tsp-kind="item"
      title={readString(props, 'title')}
      style={tspBoxStyle(props)}
      onMouseDown={keepTerminalFocus}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={cn(
        'flex min-h-7 min-w-0 shrink-0 items-center gap-2 rounded-md px-2 py-1 text-sm',
        disabled ? 'cursor-default opacity-50' : 'cursor-pointer hover:bg-accent/50',
        selected && 'bg-accent text-accent-foreground hover:bg-accent',
        tone && TSP_TONE_TEXT_CLASS[tone]
      )}
    >
      {icon || list?.iconColumn ? (
        <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
          {icon ? <TspNamedIcon name={icon} className="size-3.5" /> : null}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">
          <TspRichText spans={label} className="whitespace-pre" />
        </span>
        {detail.length > 0 ? (
          <span className="truncate text-xs text-muted-foreground">
            <TspRichText spans={detail} className="whitespace-pre" />
          </span>
        ) : null}
      </span>
      {value.length > 0 ? (
        <span className="max-w-[50%] shrink-0 truncate text-xs text-muted-foreground">
          <TspRichText spans={value} className="whitespace-pre" />
        </span>
      ) : null}
      {hint.length > 0 ? <TspPickerKeys keys={hint} /> : null}
      <TspChildren node={node} />
    </div>
  )
}
