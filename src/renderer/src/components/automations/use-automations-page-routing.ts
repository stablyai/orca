import { useEffect } from 'react'
import type { AutomationRunNotFound, AutomationsPageLocation } from './automation-page-state'
import { automationRowHostId } from './automations-page-navigation'
import { automationRunFocusKey } from './runs/automations-reveal-run'
import { isAutomationRunHiddenByFilter } from './runs/automation-runs-dashboard-model'
import { isAutomationRunOutsideRecentRail } from './runs/automation-run-identity-label'
import {
  isAutomationRunNowListed,
  automationRunNowPendingDeadline,
  isAutomationRunNowPending,
  settleAutomationRunNowPending
} from './runs/automation-run-now-pending'
import type { AutomationsPageController } from './use-automations-page-controller'
import {
  useAutomationsPageFocus,
  useAutomationsPageHistory,
  type AutomationsPageFocusTarget
} from './use-automations-page-history'

// JSON string quoting is valid CSS string quoting for the ids and keys used here.
function attributeSelector(name: string, value: string): string {
  return `[${name}=${JSON.stringify(value)}]`
}

/**
 * The run's row on the page you return to. The global Runs table can list one run id under two
 * hosts, so its rows match only by the host-qualified key; rail and history rows (one
 * automation on one host) match by id.
 */
function automationsRunReturnSelector(runId: string, rowKey: string | undefined): string {
  const byId = attributeSelector('data-automation-run-id', runId)
  return rowKey
    ? `${attributeSelector('data-automation-run-key', automationRunFocusKey(rowKey, runId))}, ${byId}:not([data-automation-run-key])`
    : byId
}

/** The run page's focus identity; the same run id can exist under two hosts. */
function automationsRunPageFocusKey(runId: string, rowKey: string | undefined): string {
  return `run:${rowKey ? automationRunFocusKey(rowKey, runId) : runId}`
}

/** A missing destination is still where the user went; replaying it shows not-found again. */
function automationsPageNotFoundLocation(notFound: AutomationRunNotFound): AutomationsPageLocation {
  return notFound.runId
    ? {
        page: 'run',
        automationId: notFound.automationId,
        runId: notFound.runId,
        hostId: notFound.hostId,
        origin: notFound.origin ?? 'automation'
      }
    : { page: 'detail', automationId: notFound.automationId, hostId: notFound.hostId }
}

/** The page to record in history, or null while it is loading or its item can't be found. */
function currentAutomationsPageLocation({
  store,
  local,
  list,
  setup
}: AutomationsPageController): AutomationsPageLocation | null {
  if (
    store.pendingAutomationRunNavigation ||
    local.isLoading ||
    (local.selectedExternalKey !== null && list.scopedExternal.loading)
  ) {
    return null
  }
  if (local.runNotFound) {
    return automationsPageNotFoundLocation(local.runNotFound)
  }
  if (local.pageView === 'runs') {
    return { page: 'runs' }
  }
  const { selected, selectedExternal } = list
  const hostId = automationRowHostId(list.selectedRow)
  if (local.pageView === 'run') {
    const run = setup.selectedAutomationRunPage
    return selected && run
      ? {
          page: 'run',
          automationId: selected.id,
          runId: run.id,
          hostId,
          origin: local.runPageOrigin
        }
      : null
  }
  if (!local.isDetailOpen) {
    return { page: 'list' }
  }
  if (selectedExternal) {
    return { page: 'external', externalKey: selectedExternal.key }
  }
  return selected
    ? {
        page: local.activePaneTab === 'runs' ? 'automationRuns' : 'detail',
        automationId: selected.id,
        hostId
      }
    : null
}

/** The page's identity for focus, and the row or link that regains focus on the way back. */
function automationsPageFocusTarget(
  { local, list, runsDashboard, setup }: AutomationsPageController,
  location: AutomationsPageLocation | null
): AutomationsPageFocusTarget | null {
  if (local.runNotFound) {
    return { key: 'not-found', page: 'not-found', parents: [], returnSelector: null }
  }
  if (!location) {
    return null
  }
  const { page } = location
  const rowKey = list.selectedRow?.key
  switch (page) {
    case 'list':
      return {
        key: page,
        page,
        parents: [],
        returnSelector: null,
        searchActive: list.searchCounts.searchActive
      }
    case 'runs':
      return {
        key: page,
        page,
        parents: [],
        returnSelector: null,
        isReturnRunHidden: runsDashboard.loading
          ? undefined
          : (runId, runKey) =>
              isAutomationRunHiddenByFilter(runsDashboard.entries, local.runsFilter, runId, runKey)
      }
    case 'detail':
      return {
        key: `detail:${rowKey ?? location.automationId}`,
        page,
        parents: ['list'],
        returnSelector: rowKey ? attributeSelector('data-automation-row-id', rowKey) : null,
        isReturnRunHidden:
          setup.selectedRunsReady && !setup.selectedRunsNotice
            ? (runId) => isAutomationRunOutsideRecentRail(setup.selectedRuns, runId)
            : undefined
      }
    case 'automationRuns':
      return {
        key: `automationRuns:${rowKey ?? location.automationId}`,
        page,
        parents: ['detail', 'list'],
        // The root crumb skips the detail page, where the list row is the way back.
        returnSelector: rowKey
          ? `[data-automation-all-runs], ${attributeSelector('data-automation-row-id', rowKey)}`
          : '[data-automation-all-runs]'
      }
    case 'run':
      return {
        key: automationsRunPageFocusKey(location.runId, rowKey),
        page,
        parents: ['detail', 'automationRuns', 'runs'],
        returnSelector: automationsRunReturnSelector(location.runId, rowKey),
        returnRunId: location.runId,
        returnRunKey: rowKey ? automationRunFocusKey(rowKey, location.runId) : undefined
      }
    case 'external':
      return {
        key: `external:${location.externalKey}`,
        page,
        parents: ['list'],
        returnSelector: attributeSelector('data-automation-external-id', location.externalKey)
      }
  }
}

/** Page identity for back/forward history and focus, plus the Run now busy state. */
export function useAutomationsPageRouting(
  controller: AutomationsPageController,
  mainRef: React.RefObject<HTMLElement | null>
): { isRunNowPending: boolean } {
  const { setup } = controller
  const { runNowPending, setRunNowPending } = controller.local
  const { selectedRow } = controller.list

  // Run now stays busy until its run is listed; a run already in progress never blocks it.
  // Each automation keeps its own request, so starting another one never frees this one.
  const selectedPending = selectedRow ? (runNowPending[selectedRow.key] ?? null) : null
  const runNowListed =
    selectedPending !== null && isAutomationRunNowListed(selectedPending, setup.selectedRuns)
  const isRunNowPending = isAutomationRunNowPending(
    selectedPending,
    selectedRow?.key,
    setup.selectedRuns
  )
  useEffect(() => {
    if (selectedPending && runNowListed) {
      const { rowKey, requestId } = selectedPending
      setRunNowPending((byRow) =>
        settleAutomationRunNowPending(byRow, rowKey, requestId, () => null)
      )
    }
  }, [runNowListed, selectedPending, setRunNowPending])

  // A menu can dispatch without selecting its row. Keep its deadline even on the list.
  useEffect(() => {
    const requests = Object.values(runNowPending)
    if (!requests.length) {
      return
    }
    const deadline = Math.min(...requests.map(automationRunNowPendingDeadline))
    const timer = setTimeout(
      () => {
        setRunNowPending((byRow) =>
          Object.fromEntries(
            Object.entries(byRow).filter(
              ([, request]) => automationRunNowPendingDeadline(request) > deadline
            )
          )
        )
      },
      Math.max(0, deadline - Date.now())
    )
    return () => clearTimeout(timer)
  }, [runNowPending, setRunNowPending])

  const location = currentAutomationsPageLocation(controller)
  useAutomationsPageHistory({ location, navigation: controller.navigation })
  useAutomationsPageFocus(automationsPageFocusTarget(controller, location), mainRef)

  return { isRunNowPending }
}
