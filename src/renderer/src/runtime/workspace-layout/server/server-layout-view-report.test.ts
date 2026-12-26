import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../../../../shared/remote-runtime/paired-request-budget'
import { LayoutReportViewParams } from '../../../../../shared/rpc-contract/workspace-layout/workspace-layout-params'
import type { SelectionState } from '../../sync-runtime-graph/window-workspace-views'
import { createServerViewReport } from './server-layout-view-report'

const calls = vi.hoisted((): unknown[] => [])

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, _method: string, params: unknown) => {
    calls.push(params)
    return { ok: true }
  }
}))

/** One group per listed tab id, so a workspace's view is as large as its tab ids. */
function reportedBatches(tabIdsByWorkspace: Record<string, string[]>) {
  const keys = Object.keys(tabIdsByWorkspace)
  const state: SelectionState = {
    activeGroupIdByWorktree: Object.fromEntries(keys.map((key) => [key, 'group-0'])),
    groupsByWorktree: Object.fromEntries(
      Object.entries(tabIdsByWorkspace).map(([key, tabIds]) => [
        key,
        tabIds.map((tabId, index) => ({ id: `group-${index}`, activeTabId: tabId }))
      ])
    ),
    tabsByWorktree: {},
    terminalLayoutsByTabId: {}
  }
  createServerViewReport('env-1', {
    serverTabId: (_key, desktopTabId) => desktopTabId,
    viewId: 'main',
    liveViewIds: () => ['main', 'second']
  }).update(state, new Set(keys))
  return calls.map((params) => {
    expect(Buffer.byteLength(JSON.stringify(params))).toBeLessThanOrEqual(
      PAIRED_REQUEST_PARAMS_MAX_BYTES
    )
    const batch = LayoutReportViewParams.parse(params)
    expect(batch).toMatchObject({
      refresh: true,
      viewId: 'main',
      liveViewIds: ['main', 'second']
    })
    return batch
  })
}

const OVERSIZED_VIEW = Array.from({ length: 600 }, (_, index) => `${'w'.repeat(2_000)}-${index}`)

describe('paired desktop view report', () => {
  beforeEach(() => {
    calls.length = 0
  })

  it('names every workspace once across batches the host accepts', () => {
    const keys = Array.from({ length: 1_330 }, (_, index) => `ws-é-${index}`)
    const batches = reportedBatches(
      Object.fromEntries(keys.map((key) => [key, [`${'é'.repeat(400)}-${key}`]]))
    )
    expect(batches).toHaveLength(2)
    expect(batches.flatMap((batch) => Object.keys(batch.activeGroupByWorkspace))).toEqual(keys)
    expect(
      batches.flatMap((batch) =>
        Object.entries(batch.viewByWorkspace ?? {}).map(
          ([key, view]) => `${key} ${view.activeTabByGroup?.['group-0']}`
        )
      )
    ).toEqual(keys.map((key) => `${key} ${'é'.repeat(400)}-${key}`))
  })

  it('leaves out only a workspace whose own view the host would refuse', () => {
    const batches = reportedBatches({ over: OVERSIZED_VIEW, ok: ['tab-ok'] })
    expect(batches.map((batch) => Object.keys(batch.viewByWorkspace ?? {}))).toEqual([['ok']])
  })

  it('still names the live windows when no workspace fits', () => {
    expect(reportedBatches({ over: OVERSIZED_VIEW })).toEqual([
      {
        activeGroupByWorkspace: {},
        refresh: true,
        viewId: 'main',
        liveViewIds: ['main', 'second']
      }
    ])
  })
})
