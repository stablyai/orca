import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../../../../shared/remote-runtime/paired-request-budget'
import type { ReportedWorkspaceView } from '../../../../../shared/workspace-layout/workspace-layout-reported-view'

type LayoutReport = {
  activeGroupByWorkspace: Record<string, string | null>
  viewByWorkspace?: Record<string, ReportedWorkspaceView>
  refresh?: true
  viewId?: string
  liveViewIds?: readonly string[]
}

const jsonByteLength = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength

/** Splits a report the host would refuse as too large; the host merges reports by workspace. */
export function splitLayoutReport(report: LayoutReport): LayoutReport[] {
  if (jsonByteLength(report) <= PAIRED_REQUEST_PARAMS_MAX_BYTES) {
    return [report]
  }
  const { activeGroupByWorkspace: groups, viewByWorkspace: views = {}, ...identity } = report
  const emptyBytes = jsonByteLength({
    ...identity,
    activeGroupByWorkspace: {},
    viewByWorkspace: {}
  })
  const batches: LayoutReport[] = []
  let batchGroups: Record<string, string | null> = {}
  let batchViews: Record<string, ReportedWorkspaceView> = {}
  let batchBytes = Number.POSITIVE_INFINITY
  for (const key of new Set([...Object.keys(groups), ...Object.keys(views)])) {
    const group = Object.hasOwn(groups, key) ? { [key]: groups[key] } : {}
    const view = Object.hasOwn(views, key) ? { [key]: views[key] } : {}
    // Each entry is measured with its own braces, which outweigh the comma that joins it.
    const entryBytes = jsonByteLength(group) + jsonByteLength(view)
    if (emptyBytes + entryBytes > PAIRED_REQUEST_PARAMS_MAX_BYTES) {
      console.warn('[layout-owner] a workspace view report exceeds the paired params budget')
      continue
    }
    if (batchBytes + entryBytes > PAIRED_REQUEST_PARAMS_MAX_BYTES) {
      batchGroups = {}
      batchViews = {}
      batchBytes = emptyBytes
      batches.push({
        ...identity,
        activeGroupByWorkspace: batchGroups,
        viewByWorkspace: batchViews
      })
    }
    Object.assign(batchGroups, group)
    Object.assign(batchViews, view)
    batchBytes += entryBytes
  }
  // The host prunes crashed windows by liveViewIds, even when no workspace fits.
  return batches.length > 0 || !report.liveViewIds
    ? batches
    : [{ ...identity, activeGroupByWorkspace: {} }]
}
