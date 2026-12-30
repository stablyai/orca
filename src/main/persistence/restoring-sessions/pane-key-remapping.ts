import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { ACTIVITY_MARK_FIELDS } from '#shared/agent-status/activity-marks/activity-mark-patch'
import { rewriteEveryPersonsActivityMarks } from '#shared/agent-status/activity-marks/every-person-activity-marks'
import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '#shared/workspace-layout/stable-pane-id'

type PaneLeafRemap = Map<string, Map<string, string>>

function resolveRemappedPaneKey(
  paneKey: string,
  leafIdByInputLeafIdByTabId: PaneLeafRemap
): string | null {
  if (parsePaneKey(paneKey)) {
    return null
  }
  const delimiter = paneKey.indexOf(':')
  if (delimiter <= 0 || delimiter === paneKey.length - 1) {
    return null
  }
  const tabId = paneKey.slice(0, delimiter)
  const remappedLeafId = leafIdByInputLeafIdByTabId.get(tabId)?.get(paneKey.slice(delimiter + 1))
  // makePaneKey cannot throw here: tabId is non-empty and colon-free by construction.
  return remappedLeafId && isTerminalLeafId(remappedLeafId)
    ? makePaneKey(tabId, remappedLeafId)
    : null
}

function remapPaneKeys<T extends number>(
  values: Record<string, T> | undefined,
  leafIdByInputLeafIdByTabId: PaneLeafRemap
): { values: Record<string, T> | undefined; changed: boolean } {
  // Classify first to avoid rebuilding large unchanged maps on every session write.
  if (
    !values ||
    !Object.keys(values).some(
      (paneKey) => resolveRemappedPaneKey(paneKey, leafIdByInputLeafIdByTabId) !== null
    )
  ) {
    return { values, changed: false }
  }

  const next: Record<string, T> = {}
  for (const [paneKey, value] of Object.entries(values)) {
    // Promoted UUID keys retain the largest value on collision.
    const target = resolveRemappedPaneKey(paneKey, leafIdByInputLeafIdByTabId) ?? paneKey
    const existing = next[target]
    next[target] = existing === undefined ? value : (Math.max(existing, value) as T)
  }
  return { values: next, changed: true }
}

/** Every person's Activity marks and this host's agent questions with their pane keys remapped; the same `ui` when none moved. */
export function remapActivityMarkPaneKeys(
  ui: PersistedState['ui'] | undefined,
  leafIdByInputLeafIdByTabId: PaneLeafRemap
): PersistedState['ui'] | undefined {
  if (!ui) {
    return ui
  }
  const marked = rewriteEveryPersonsActivityMarks(ui, (marks) => {
    let next = marks
    for (const field of ACTIVITY_MARK_FIELDS) {
      const remapped = remapPaneKeys(marks[field], leafIdByInputLeafIdByTabId)
      if (remapped.changed) {
        next = { ...next, [field]: remapped.values }
      }
    }
    return next
  })
  return remapAgentQuestionPaneKeys(marked, (paneKey) =>
    resolveRemappedPaneKey(paneKey, leafIdByInputLeafIdByTabId)
  )
}

/** Agent questions with each moved pane's new key; the same `ui` when none moved. */
export function remapAgentQuestionPaneKeys(
  ui: PersistedState['ui'],
  resolve: (paneKey: string) => string | null
): PersistedState['ui'] {
  const questions = ui.agentQuestions
  if (!questions?.some((question) => resolve(question.paneKey) !== null)) {
    return ui
  }
  return {
    ...ui,
    agentQuestions: questions.map((question) => {
      const paneKey = resolve(question.paneKey)
      return paneKey ? { ...question, paneKey } : question
    })
  }
}
