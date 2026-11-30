import { useTranslate } from '@/i18n/use-translate'
import type { Element } from 'hast'
import {
  Children,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode
} from 'react'
import {
  markdownPreviewColumnSize,
  markdownPreviewTableColumnWidths,
  markdownPreviewTableSize,
  markdownPreviewTableWidthKey,
  resizeMarkdownPreviewColumn
} from './markdown-preview-table-layout'
import {
  clearMarkdownPreviewTableWidths,
  markdownPreviewTableWidths,
  setMarkdownPreviewTableWidths,
  subscribeMarkdownPreviewTableWidths
} from './markdown-preview-table-widths'

const MarkdownPreviewTableFileContext = createContext('')

function noSharedTableWidths(): null {
  return null
}

export function MarkdownPreviewTableFileScope({
  filePath,
  children
}: {
  filePath: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <MarkdownPreviewTableFileContext value={filePath}>{children}</MarkdownPreviewTableFileContext>
  )
}

function widthsFromEdges(edges: readonly number[]): number[] {
  return edges.map((edge, index) => edge - (index === 0 ? 0 : edges[index - 1]))
}

function sameEdges(left: readonly number[], right: readonly number[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => Math.abs(value - right[index]) < 0.5)
  )
}

function withoutColgroup(children: ReactNode): ReactNode[] {
  return Children.toArray(children).filter(
    (child) => !(isValidElement(child) && child.type === 'colgroup')
  )
}

function previewFlag(value: unknown): string | undefined {
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false'
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value)
  }
  return undefined
}

function MarkdownPreviewColumnResize({
  index,
  left,
  width,
  onResize,
  onReset
}: {
  index: number
  left: number
  width: number
  onResize: (index: number, next: number) => void
  onReset: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const drag = useRef<{ x: number; width: number } | null>(null)
  const frame = useRef<number | null>(null)
  const pending = useRef(width)
  useLayoutEffect(
    () => () => {
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current)
      }
    },
    []
  )
  const finish = (): void => {
    if (!drag.current) {
      return
    }
    drag.current = null
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current)
      frame.current = null
      onResize(index, pending.current)
    }
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t('csv.resizeColumn', 'Resize column {{column}}', { column: index + 1 })}
      aria-valuemin={48}
      aria-valuemax={960}
      aria-valuenow={Math.round(width)}
      className="markdown-table-resize"
      style={{ left }}
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        if (event.currentTarget.setPointerCapture) {
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        drag.current = { x: event.clientX, width }
        pending.current = width
      }}
      onPointerMove={(event) => {
        if (!drag.current) {
          return
        }
        pending.current = drag.current.width + event.clientX - drag.current.x
        if (frame.current === null) {
          frame.current = requestAnimationFrame(() => {
            frame.current = null
            onResize(index, pending.current)
          })
        }
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onReset()
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          onResize(index, width + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 40 : 8))
        } else if (event.key === 'Home') {
          event.preventDefault()
          onReset()
        }
      }}
    />
  )
}

export function MarkdownPreviewTableView({
  node,
  children,
  style: _style,
  ...props
}: Omit<ComponentProps<'table'>, 'style'> & {
  node?: Element
  style?: unknown
}): React.JSX.Element {
  const filePath = useContext(MarkdownPreviewTableFileContext)
  const automatic = useMemo(() => (node ? markdownPreviewTableColumnWidths(node) : null), [node])
  const key = useMemo(() => markdownPreviewTableWidthKey(node, filePath), [node, filePath])
  const readShared = useCallback(() => (key ? markdownPreviewTableWidths(key) : null), [key])
  const shared = useSyncExternalStore(
    subscribeMarkdownPreviewTableWidths,
    readShared,
    noSharedTableWidths
  )
  const [localWidths, setLocalWidths] = useState<number[] | null>(null)
  const candidate = key ? shared : localWidths
  const override =
    automatic && candidate && candidate.length === automatic.length ? candidate : null
  const tableRef = useRef<HTMLTableElement>(null)
  const [edges, setEdges] = useState<number[]>([])
  const layoutSignature = `${automatic?.join(',') ?? ''}|${override?.join(',') ?? ''}`

  useLayoutEffect(() => {
    const table = tableRef.current
    if (!table || !automatic) {
      return
    }
    const update = (): void => {
      const row = table.rows[0]
      if (!row) {
        return
      }
      const left = table.getBoundingClientRect().left
      const next = [...row.cells].map((cell) => cell.getBoundingClientRect().right - left)
      setEdges((current) => (sameEdges(current, next) ? current : next))
    }
    update()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(update)
    observer.observe(table)
    return () => observer.disconnect()
  }, [automatic, layoutSignature])

  const commit = (widths: number[] | null): void => {
    if (!key) {
      setLocalWidths(widths)
      return
    }
    if (widths) {
      setMarkdownPreviewTableWidths(key, widths)
    } else {
      clearMarkdownPreviewTableWidths(key)
    }
  }
  const resizeColumn = (index: number, next: number): void => {
    if (!automatic) {
      return
    }
    const base = override ?? widthsFromEdges(edges)
    if (base.length !== automatic.length) {
      return
    }
    commit(resizeMarkdownPreviewColumn(base, index, next))
  }
  const columnWidths = automatic ? (override ?? widthsFromEdges(edges)) : []
  const start = previewFlag(node?.properties.dataPreviewTableStart)
  const end = previewFlag(node?.properties.dataPreviewTableEnd)

  if (!automatic) {
    return (
      <div
        className="markdown-table-scroll"
        data-preview-table-start={start}
        data-preview-table-end={end}
      >
        <table {...props}>{children}</table>
      </div>
    )
  }

  return (
    <div
      className="markdown-table-scroll"
      data-preview-table-start={start}
      data-preview-table-end={end}
    >
      <table
        {...props}
        ref={tableRef}
        style={
          override
            ? { tableLayout: 'fixed', width: override.reduce((total, width) => total + width, 0) }
            : {
                tableLayout: 'fixed',
                width: markdownPreviewTableSize(automatic),
                minWidth: '100%'
              }
        }
      >
        <colgroup>
          {(override ?? automatic).map((width, index) => (
            <col
              key={index}
              style={{ width: override ? `${width}px` : markdownPreviewColumnSize(width) }}
            />
          ))}
        </colgroup>
        {withoutColgroup(children)}
      </table>
      {edges.length === automatic.length
        ? edges
            .map((edge, index) => ({
              id: `column-${index}`,
              index,
              edge,
              width: columnWidths[index] ?? edge
            }))
            .map((column) => (
              <MarkdownPreviewColumnResize
                key={column.id}
                index={column.index}
                left={column.edge}
                width={column.width}
                onResize={resizeColumn}
                onReset={() => commit(null)}
              />
            ))
        : null}
    </div>
  )
}
