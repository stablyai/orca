// Split paired layout.reportView params so each call stays under the host inbound JSON cap.

import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../../../../shared/remote-runtime/paired-request-budget'
import type { ReportedWorkspaceView } from '../../../../../shared/workspace-layout/workspace-layout-reported-view'

export type LayoutReportParams = {
  activeGroupByWorkspace: Record<string, string | null>
  viewByWorkspace?: Record<string, ReportedWorkspaceView>
  refresh?: true
  viewId?: string
  liveViewIds?: readonly string[]
}

const jsonByteLength = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength

const paramsByteLength = (params: LayoutReportParams): number => jsonByteLength(params)

function layoutReportParams(
  activeGroupByWorkspace: Record<string, string | null>,
  viewByWorkspace: Record<string, ReportedWorkspaceView>,
  refresh: boolean,
  viewId: string | undefined,
  liveViewIds: readonly string[] | undefined
): LayoutReportParams {
  return {
    activeGroupByWorkspace,
    ...(Object.keys(viewByWorkspace).length > 0 ? { viewByWorkspace } : {}),
    ...(refresh ? { refresh: true } : {}),
    ...(viewId ? { viewId } : {}),
    ...(liveViewIds && liveViewIds.length > 0 ? { liveViewIds } : {})
  }
}

/** JSON size of one `"key":value` entry, excluding a leading comma. */
const entryByteLength = (key: string, value: unknown): number =>
  jsonByteLength(key) + 1 + jsonByteLength(value)

/** Byte length of `layoutReportParams` from running map sizes, matching JSON.stringify. */
function countedParamsByteLength(
  activeInner: number,
  viewCount: number,
  viewInner: number,
  refresh: boolean,
  viewId: string | undefined,
  liveViewIds: readonly string[] | undefined
): number {
  let bytes = 1 + jsonByteLength('activeGroupByWorkspace') + 1 + 1 + activeInner + 1
  if (viewCount > 0) {
    bytes += 1 + jsonByteLength('viewByWorkspace') + 1 + 1 + viewInner + 1
  }
  if (refresh) {
    bytes += 1 + jsonByteLength('refresh') + 1 + jsonByteLength(true)
  }
  if (viewId) {
    bytes += 1 + jsonByteLength('viewId') + 1 + jsonByteLength(viewId)
  }
  if (liveViewIds && liveViewIds.length > 0) {
    bytes += 1 + jsonByteLength('liveViewIds') + 1 + jsonByteLength(liveViewIds)
  }
  return bytes + 1
}

/** Split a report so each call stays under the host inbound JSON cap. Merge is by named workspace. */
export function splitLayoutReport(
  activeGroupByWorkspace: Record<string, string | null>,
  viewByWorkspace: Record<string, ReportedWorkspaceView>,
  refresh: boolean,
  viewId: string | undefined,
  liveViewIds: readonly string[] | undefined
): LayoutReportParams[] {
  const full = layoutReportParams(
    activeGroupByWorkspace,
    viewByWorkspace,
    refresh,
    viewId,
    liveViewIds
  )
  if (paramsByteLength(full) <= PAIRED_REQUEST_PARAMS_MAX_BYTES) {
    return [full]
  }
  const keys = [
    ...new Set([...Object.keys(activeGroupByWorkspace), ...Object.keys(viewByWorkspace)])
  ]
  const batches: LayoutReportParams[] = []
  let currentActive: Record<string, string | null> = {}
  let currentViews: Record<string, ReportedWorkspaceView> = {}
  let currentActiveCount = 0
  let currentViewCount = 0
  let currentActiveInner = 0
  let currentViewInner = 0
  const resetCurrent = (): void => {
    currentActive = {}
    currentViews = {}
    currentActiveCount = 0
    currentViewCount = 0
    currentActiveInner = 0
    currentViewInner = 0
  }
  const flush = (): void => {
    if (currentActiveCount === 0 && currentViewCount === 0) {
      return
    }
    const params = layoutReportParams(currentActive, currentViews, refresh, viewId, liveViewIds)
    // A single workspace can still exceed the cap; skip it so the paired socket is not closed.
    if (paramsByteLength(params) > PAIRED_REQUEST_PARAMS_MAX_BYTES) {
      console.warn('[layout-owner] a workspace view report exceeds the paired params budget')
      resetCurrent()
      return
    }
    batches.push(params)
    resetCurrent()
  }
  for (const key of keys) {
    const hasActive = Object.hasOwn(activeGroupByWorkspace, key)
    const hasView = Object.hasOwn(viewByWorkspace, key)
    const nextActiveInner =
      currentActiveInner +
      (hasActive
        ? (currentActiveCount > 0 ? 1 : 0) + entryByteLength(key, activeGroupByWorkspace[key])
        : 0)
    const nextViewInner =
      currentViewInner +
      (hasView ? (currentViewCount > 0 ? 1 : 0) + entryByteLength(key, viewByWorkspace[key]) : 0)
    const nextViewCount = currentViewCount + (hasView ? 1 : 0)
    const nextBytes = countedParamsByteLength(
      nextActiveInner,
      nextViewCount,
      nextViewInner,
      refresh,
      viewId,
      liveViewIds
    )
    if (
      (currentActiveCount > 0 || currentViewCount > 0) &&
      nextBytes > PAIRED_REQUEST_PARAMS_MAX_BYTES
    ) {
      flush()
      currentActive = hasActive ? { [key]: activeGroupByWorkspace[key] } : {}
      currentViews = hasView ? { [key]: viewByWorkspace[key] } : {}
      currentActiveCount = hasActive ? 1 : 0
      currentViewCount = hasView ? 1 : 0
      currentActiveInner = hasActive ? entryByteLength(key, activeGroupByWorkspace[key]) : 0
      currentViewInner = hasView ? entryByteLength(key, viewByWorkspace[key]) : 0
    } else {
      if (hasActive) {
        currentActive[key] = activeGroupByWorkspace[key]
        currentActiveCount += 1
      }
      if (hasView) {
        currentViews[key] = viewByWorkspace[key]
        currentViewCount += 1
      }
      currentActiveInner = nextActiveInner
      currentViewInner = nextViewInner
    }
  }
  flush()
  // An all-oversized refresh still has to name live windows so the host can prune crashed ones.
  if (batches.length === 0 && refresh && viewId && liveViewIds && liveViewIds.length > 0) {
    batches.push(layoutReportParams({}, {}, true, viewId, liveViewIds))
  }
  return batches
}
