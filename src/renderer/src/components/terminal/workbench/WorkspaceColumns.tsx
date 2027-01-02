import { useTranslate } from '@/i18n/use-translate'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { useAppStore } from '@/store'
import { ChevronDown, Columns2, Grid2X2, X } from 'lucide-react'
import { useState } from 'react'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import type { TerminalController } from './use-terminal-controller'

type Column = { id: string; width: number }
const equal = (ids: string[]): Column[] => ids.map((id) => ({ id, width: 100 / ids.length }))
const label = (path: string) => path.split(/[\\/]/).findLast(Boolean) ?? path

function WorkspaceDivider({
  position,
  horizontal = false,
  span = 100,
  move,
  reset
}: {
  position: number
  horizontal?: boolean
  span?: number
  move: (position: number) => void
  reset: () => void
}) {
  const t = useTranslate()
  return (
    <div
      role="separator"
      aria-label={
        horizontal
          ? t('workspaceGrid.rows', 'Resize workspace rows')
          : t('workspaceGrid.columns', 'Resize workspaces')
      }
      aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      aria-valuenow={Math.round(position)}
      tabIndex={0}
      className={`absolute z-50 touch-none bg-border hover:bg-muted-foreground focus-visible:bg-foreground ${horizontal ? 'inset-x-0 h-1.5 -translate-y-1/2 cursor-row-resize' : 'top-0 w-1.5 -translate-x-1/2 cursor-col-resize'}`}
      style={horizontal ? { top: `${position}%` } : { left: `${position}%`, height: `${span}%` }}
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
          return
        }
        const rect = e.currentTarget.offsetParent!.getBoundingClientRect()
        const length = horizontal ? rect.height : rect.width
        if (length) {
          move((100 * (horizontal ? e.clientY - rect.top : e.clientX - rect.left)) / length)
        }
      }}
      onKeyDown={(e) => {
        const [back, forward] = horizontal ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
        if (e.key === back || e.key === forward) {
          e.preventDefault()
          e.stopPropagation()
          move(position + (e.key === back ? -3 : 3))
        }
      }}
      onDoubleClick={reset}
    />
  )
}

const clampSplit = (value: number) => Math.max(30, Math.min(70, value))

export function useWorkspaceColumns(controller: TerminalController) {
  const t = useTranslate()
  const {
    renderedActiveWorktreeId: active,
    workspaceSurfaces,
    getEffectiveLayoutForWorktree
  } = controller
  const [layout, setLayout] = useState<{ columns: Column[]; selected: string | null }>({
    columns: [],
    selected: null
  })
  const options = workspaceSurfaces.filter((w) => getEffectiveLayoutForWorktree(w.id))
  const available = new Set(options.map((w) => w.id))
  const current = active && available.has(active) ? active : null
  let columns = layout.columns
  if (current) {
    // Sidebar and shortcut navigation replace only the selected column.
    if (!columns.some((c) => c.id === current)) {
      columns = columns.length
        ? columns.map((c) => (c.id === layout.selected ? { ...c, id: current } : c))
        : equal([current])
    }
    if (columns.some((c) => !available.has(c.id))) {
      columns = equal(columns.filter((c) => available.has(c.id)).map((c) => c.id))
    }
    if (columns !== layout.columns || current !== layout.selected) {
      setLayout({ columns, selected: current })
    }
  }
  const shown = current && controller.activeView === 'terminal' ? columns : []
  const unused = options.filter((w) => !columns.some((c) => c.id === w.id))
  function select(id: string) {
    if (id !== current) {
      void activateWorktreeFromSidebar(id)
    }
  }
  function restoreTerminalFocus() {
    if (controller.activeTabType === 'terminal' && controller.activeTabId) {
      const tabId = controller.activeTabId
      focusTerminalTabSurface(tabId, null, {
        onlyIfFocusUnclaimed: true,
        shouldFocus: () => {
          const state = useAppStore.getState()
          return (
            state.activeView === 'terminal' &&
            state.activeWorktreeId === current &&
            state.activeTabId === tabId &&
            state.activeTabType === 'terminal'
          )
        }
      })
    }
  }
  function close(id: string) {
    const remaining = columns.filter((c) => c.id !== id).map((c) => c.id)
    const next = current === id ? remaining[0]! : current!
    if (current === next) {
      restoreTerminalFocus()
    }
    select(next)
    setLayout({ columns: equal(remaining), selected: next })
  }
  function resize(index: number, position: number) {
    const start = columns.slice(0, index).reduce((sum, c) => sum + c.width, 0)
    const total = columns[index]!.width + columns[index + 1]!.width
    const min = 50 / columns.length
    const width = Math.max(min, Math.min(total - min, position - start))
    setLayout({
      selected: current,
      columns: columns.map((c, i) =>
        i === index ? { ...c, width } : i === index + 1 ? { ...c, width: total - width } : c
      )
    })
  }
  const [preferGrid, setPreferGrid] = useState(true)
  const [columnSplit, setColumnSplit] = useState(50)
  const [rowSplit, setRowSplit] = useState(50)
  const grid = preferGrid && shown.length >= 3
  const frames = shown.map(({ id, width }, i) => {
    const right = i % 2 === 1
    const lower = i >= 2
    const x = grid
      ? right
        ? columnSplit
        : 0
      : shown.slice(0, i).reduce((sum, c) => sum + c.width, 0)
    const y = grid && lower ? rowSplit : 0
    const w = grid
      ? lower && shown.length === 3
        ? 100
        : right
          ? 100 - columnSplit
          : columnSplit
      : width
    const h = grid ? (lower ? 100 - rowSplit : rowSplit) : 100
    const header = { left: `${x}%`, width: `${w}%`, top: `${y}%` }
    const body = { ...header, top: `calc(${y}% + 2rem)`, height: `calc(${h}% - 2rem)` }
    return { id, header, body, end: x + w }
  })
  const toolbar =
    shown.length && options.length > 1 ? (
      <>
        {frames.map(({ id, header }, index) => {
          const path = options.find((w) => w.id === id)!.path
          return (
            <div
              key={id}
              style={header}
              className={`titlebar-no-drag absolute z-40 flex h-8 items-center gap-1 border-b px-2 min-w-0 text-xs ${current === id ? 'border-foreground bg-background' : 'border-border bg-muted text-muted-foreground'}`}
            >
              <button
                className="truncate text-left flex-1 hover:text-foreground"
                onMouseDown={(e) => e.preventDefault()}
                aria-pressed={current === id}
                title={path}
                onClick={() => select(id)}
              >
                {label(path)}
              </button>
              <WorkspaceActions
                id={id}
                path={path}
                unused={unused}
                count={columns.length}
                toggle={
                  index === 0 && columns.length >= 3
                    ? () => {
                        setPreferGrid(!grid)
                        restoreTerminalFocus()
                      }
                    : undefined
                }
                grid={grid}
                close={() => close(id)}
                change={(target) => {
                  setLayout({
                    columns: columns.map((c) => (c.id === id ? { ...c, id: target } : c)),
                    selected: target
                  })
                  select(target)
                }}
                split={(target) => {
                  const ids = columns.map((c) => c.id)
                  ids.splice(index + 1, 0, target)
                  setLayout({ columns: equal(ids), selected: current })
                  select(target)
                }}
              />
            </div>
          )
        })}
      </>
    ) : null
  const controls =
    frames.length > 1 ? (
      <>
        {frames.map(({ id, body, end }, i) => (
          <div key={id}>
            {id !== current && (
              <button
                className="absolute z-40 cursor-pointer bg-transparent focus-visible:ring-inset focus-visible:ring-2"
                style={body}
                aria-label={t('workspaceGrid.focus', 'Focus {{name}}', {
                  name: label(options.find((w) => w.id === id)!.path)
                })}
                onClick={() => select(id)}
              />
            )}
            {!grid && i < frames.length - 1 && (
              <WorkspaceDivider
                position={end}
                move={(position) => resize(i, position)}
                reset={() =>
                  setLayout({ columns: equal(columns.map((c) => c.id)), selected: current })
                }
              />
            )}
          </div>
        ))}
        {grid && (
          <>
            <WorkspaceDivider
              position={columnSplit}
              span={frames.length === 3 ? rowSplit : 100}
              move={(v) => setColumnSplit(clampSplit(v))}
              reset={() => setColumnSplit(50)}
            />
            <WorkspaceDivider
              horizontal
              position={rowSplit}
              move={(v) => setRowSplit(clampSplit(v))}
              reset={() => setRowSplit(50)}
            />
          </>
        )}
      </>
    ) : null
  return { frames, toolbar, controls }
}

function WorkspaceActions({
  id,
  path,
  grid,
  unused,
  count,
  toggle,
  change,
  split,
  close
}: {
  id: string
  path: string
  grid: boolean
  unused: readonly { id: string; path: string }[]
  count: number
  toggle?: (() => void) | undefined
  change: (id: string) => void
  split: (id: string) => void
  close: () => void
}) {
  const t = useTranslate()
  const name = label(path)
  const layoutLabel = grid
    ? t('workspaceGrid.row', 'Arrange in a single row')
    : t('workspaceGrid.grid', 'Arrange in a 2×2 grid')
  const changeLabel = t('workspaceGrid.change', 'Change workspace {{name}}', { name })
  const splitLabel = t('workspaceGrid.split', 'Split workspace')
  const closeLabel = t('workspaceGrid.close', 'Close column {{name}}', { name })
  return (
    <>
      {toggle && (
        <button
          className="flex shrink-0 items-center gap-1 rounded p-1 hover:bg-accent"
          title={layoutLabel}
          aria-label={layoutLabel}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggle}
        >
          {grid ? <Columns2 size={14} /> : <Grid2X2 size={14} />}
        </button>
      )}
      {count > 1 && unused.length > 0 && (
        <label
          className="relative rounded p-1 hover:bg-accent focus-within:ring-1"
          title={changeLabel}
        >
          <ChevronDown size={14} />
          <select
            aria-label={changeLabel}
            value={id}
            className="absolute inset-0 w-full cursor-pointer opacity-0"
            onChange={(e) => {
              const target = e.target.value
              if (target === id) {
                return
              }
              change(target)
            }}
          >
            <option value={id}>{path}</option>
            {unused.map((w) => (
              <option key={w.id} value={w.id}>
                {w.path}
              </option>
            ))}
          </select>
        </label>
      )}
      {unused.length > 0 && count < 4 && (
        <label
          className="relative flex items-center gap-1 rounded px-1 hover:bg-accent focus-within:ring-1"
          title={splitLabel}
        >
          <Columns2 size={14} />
          {count === 1 ? t('workspaceGrid.short', 'Split') : null}
          <select
            aria-label={splitLabel}
            value=""
            className="absolute inset-0 w-full cursor-pointer opacity-0"
            onChange={(e) => {
              const target = e.target.value
              if (!target) {
                return
              }
              split(target)
            }}
          >
            <option value="" disabled>
              {splitLabel}
            </option>
            {unused.map((w) => (
              <option key={w.id} value={w.id}>
                {w.path}
              </option>
            ))}
          </select>
        </label>
      )}
      {count > 1 && (
        <button
          title={closeLabel}
          aria-label={closeLabel}
          className="rounded p-1 hover:bg-accent"
          onMouseDown={(e) => e.preventDefault()}
          onClick={close}
        >
          <X size={14} />
        </button>
      )}
    </>
  )
}
