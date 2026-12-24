import { useState } from 'react'
import {
  JIRA_LIST_COLUMNS,
  type JiraListColumnId,
  type JiraListColumnWidths
} from './jira-list-columns'

export const JIRA_MIN_COLUMN_WIDTH = 60
// Wider than any screen, so the title's on-screen width is never cut by the first resize.
export const JIRA_MAX_COLUMN_WIDTH = 8000

const STORAGE_KEY = 'orca.jira.list-column-widths.v1'

export type JiraColumnFitRequest = {
  column: JiraListColumnId
  headerWidth: number
  /** Every column's width as shown when the fit was requested. */
  widths: JiraListColumnWidths
}

function loadJiraListColumnWidths(): JiraListColumnWidths {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (typeof raw !== 'object' || raw === null) {
      return {}
    }
    const saved = new Map<string, unknown>(Object.entries(raw))
    const widths: JiraListColumnWidths = {}
    for (const { id } of JIRA_LIST_COLUMNS) {
      const width = saved.get(id)
      if (
        typeof width === 'number' &&
        width >= JIRA_MIN_COLUMN_WIDTH &&
        width <= JIRA_MAX_COLUMN_WIDTH
      ) {
        widths[id] = width
      }
    }
    // Every resize saves the title; without it the other widths cannot be trusted.
    return widths.title === undefined ? {} : widths
  } catch {
    return {}
  }
}

export function useJiraListColumnWidths() {
  const [widths, setWidths] = useState(loadJiraListColumnWidths)
  const [fitRequest, setFitRequest] = useState<JiraColumnFitRequest | null>(null)
  const changeWidths = (next: JiraListColumnWidths): void => {
    setWidths(next)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      // The live view stays usable when browser storage is unavailable or full.
    }
  }
  const applyFit = (contentWidth: number): void => {
    if (!fitRequest) {
      return
    }
    // With no rows to measure, such as while loading, keep the current width.
    if (contentWidth > 0) {
      const width = Math.ceil(Math.max(contentWidth, fitRequest.headerWidth))
      changeWidths({
        ...fitRequest.widths,
        [fitRequest.column]: Math.min(JIRA_MAX_COLUMN_WIDTH, Math.max(JIRA_MIN_COLUMN_WIDTH, width))
      })
    }
    setFitRequest(null)
  }
  return { widths, changeWidths, fitRequest, requestFit: setFitRequest, applyFit }
}
