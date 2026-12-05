import { GIT_HISTORY_FULL_TIMESTAMP_MIN_WIDTH } from '@/components/right-sidebar/source-control/sync/git-history-format'
import {
  getGitHistoryItemLaneIndex,
  type GitHistoryItemViewModel
} from '../../../../../shared/git/history/git-history-graph'
import {
  clampGitGraphColumnWidth,
  GIT_GRAPH_DEFAULT_LAYOUT,
  GIT_GRAPH_GRAPH_CELL_PADDING_X,
  type GitGraphColumnKey
} from './git-graph-columns'

const SWIMLANE_WIDTH = 11

function measureTextContentWidth(element: Element): number {
  const range = document.createRange()
  range.selectNodeContents(element)
  return Math.ceil(range.getBoundingClientRect().width)
}

function measureWidestOffscreenTextWidth(
  container: HTMLElement,
  texts: Iterable<string>,
  className: string
): number {
  const probe = document.createElement('span')
  probe.className = className
  probe.style.position = 'absolute'
  probe.style.visibility = 'hidden'
  probe.style.whiteSpace = 'nowrap'
  probe.style.pointerEvents = 'none'
  container.appendChild(probe)
  let widest = 0
  for (const text of texts) {
    probe.textContent = text
    widest = Math.max(widest, Math.ceil(probe.getBoundingClientRect().width))
  }
  probe.remove()
  return widest
}

function cellPaddingX(column: GitGraphColumnKey): number {
  return column === 'refs' || column === 'date' ? 8 : 16
}

export function measureGitGraphColumnAutoFitWidth({
  column,
  container,
  visibleRows,
  currentDateWidth,
  maxGraphWidth
}: {
  column: GitGraphColumnKey
  container: HTMLElement | null
  visibleRows: readonly GitHistoryItemViewModel[]
  currentDateWidth: number
  maxGraphWidth: number
}): number {
  const padX = cellPaddingX(column)
  const headerLabel = container?.querySelector(`[data-git-graph-header-col="${column}"] > span`)
  let widest = headerLabel ? measureTextContentWidth(headerLabel) + padX + 8 : 0

  if (column === 'graph') {
    for (const row of visibleRows) {
      const lanes = Math.max(
        row.inputSwimlanes.length,
        row.outputSwimlanes.length,
        getGitHistoryItemLaneIndex(row) + 1,
        1
      )
      widest = Math.max(widest, (lanes + 1) * SWIMLANE_WIDTH + GIT_GRAPH_GRAPH_CELL_PADDING_X)
    }
    return clampGitGraphColumnWidth('graph', widest, maxGraphWidth)
  }

  if (!container) {
    const fallback = GIT_GRAPH_DEFAULT_LAYOUT[column] ?? 200
    return clampGitGraphColumnWidth(column, fallback, maxGraphWidth)
  }

  if (column === 'refs') {
    for (const cell of container.querySelectorAll<HTMLElement>('[data-git-graph-col="refs"]')) {
      const strip = cell.firstElementChild
      if (!strip || strip.children.length === 0) {
        continue
      }
      let rowWidth = 0
      for (let i = 0; i < strip.children.length; i += 1) {
        const child = strip.children[i]!
        const label = child.querySelector<HTMLElement>('[title]')
        if (label) {
          const chrome = Math.max(
            14,
            Math.ceil(child.getBoundingClientRect().width - label.getBoundingClientRect().width)
          )
          rowWidth += chrome + measureTextContentWidth(label)
        } else {
          rowWidth += Math.ceil(child.getBoundingClientRect().width)
        }
        if (i > 0) {
          rowWidth += 4
        }
      }
      if (rowWidth > 0) {
        widest = Math.max(widest, rowWidth + padX + 4)
      }
    }
    return clampGitGraphColumnWidth('refs', widest, maxGraphWidth)
  }

  const cells = container.querySelectorAll<HTMLElement>(`[data-git-graph-col="${column}"]`)
  if (column === 'date') {
    if (currentDateWidth < GIT_HISTORY_FULL_TIMESTAMP_MIN_WIDTH) {
      const distinctTitles = new Set<string>()
      for (const cell of cells) {
        const full = cell.getAttribute('title') ?? ''
        if (full) {
          distinctTitles.add(full)
        }
      }
      if (distinctTitles.size > 0) {
        widest = Math.max(
          widest,
          measureWidestOffscreenTextWidth(container, distinctTitles, 'text-2xs') + padX + 4
        )
      }
    } else {
      for (const cell of cells) {
        widest = Math.max(widest, measureTextContentWidth(cell) + padX + 4)
      }
    }
    return clampGitGraphColumnWidth(
      'date',
      Math.max(GIT_HISTORY_FULL_TIMESTAMP_MIN_WIDTH, widest),
      maxGraphWidth
    )
  }

  for (const cell of cells) {
    widest = Math.max(widest, measureTextContentWidth(cell) + padX + 4)
  }
  return clampGitGraphColumnWidth(column, widest, maxGraphWidth)
}
