import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import * as WorkspaceLayoutLoadReport from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type {
  PaneLaunchStatus,
  PaneResumeOutcome,
  PublishedWorkspaceLayout
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  applyWorkspaceLayoutRecordChange,
  splitPublishedLayout,
  type LayoutRecordChanges,
  type WorkspaceLayoutRecordChange,
  type WorkspaceLayoutRecordChanges
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import { ownedEditorFileId } from '../../../../shared/workspace-session/workspace-session-pane-ownership'
import type { ProjectedLayout } from './projected-layout-partition'
import {
  diffShownWorkspaceChanges,
  shownLayouts,
  updateShownLayouts,
  type LiveFactSources
} from './shown-workspace-layouts'
import type { PaneStartFact } from './pane-start-statuses'

const stableJson = WorkspaceLayoutLoadReport.stableJson

/** Independent full-recompute oracle using stableJson on every record, matching the pre-optimization contract. */
function stableJsonIndexKind<T>(
  records: T[],
  keyOf: (record: T) => string
): { order: string[]; byKey: Map<string, { record: T; json: string }> } | null {
  const order: string[] = []
  const byKey = new Map<string, { record: T; json: string }>()
  for (const record of records) {
    const key = keyOf(record)
    const json = stableJson(record)
    const seen = byKey.get(key)
    if (seen && seen.json !== json) {
      return null
    }
    byKey.set(key, { record, json })
    order.push(key)
  }
  return { order, byKey }
}

function stableJsonDiffKind<T>(
  before: { order: string[]; byKey: Map<string, { record: T; json: string }> },
  after: { order: string[]; byKey: Map<string, { record: T; json: string }> },
  ordered: boolean
): LayoutRecordChanges<T> | undefined {
  const set: T[] = []
  for (const [key, entry] of after.byKey) {
    if (before.byKey.get(key)?.json !== entry.json) {
      set.push(entry.record)
    }
  }
  const removed = [...before.byKey.keys()].filter((key) => !after.byKey.has(key))
  const sameOrder =
    before.order.length === after.order.length &&
    before.order.every((key, i) => key === after.order[i])
  const order = ordered && !sameOrder ? after.order : undefined
  if (set.length === 0 && removed.length === 0 && !order) {
    return undefined
  }
  return {
    ...(set.length > 0 ? { set } : {}),
    ...(removed.length > 0 ? { removed } : {}),
    ...(order ? { order } : {})
  }
}

function fullRecomputeStableJsonDiff(
  key: string,
  before: PublishedWorkspaceLayout | undefined,
  after: PublishedWorkspaceLayout
): WorkspaceLayoutRecordChange | null {
  if (!before) {
    return { key, change: 'layout', layout: after }
  }
  const b = splitPublishedLayout(before)
  const a = splitPublishedLayout(after)
  const bTabs = stableJsonIndexKind(b.tabs, (r) => r.id)
  const aTabs = stableJsonIndexKind(a.tabs, (r) => r.id)
  const bTrees = stableJsonIndexKind(b.paneTrees, (r) => r.tabId)
  const aTrees = stableJsonIndexKind(a.paneTrees, (r) => r.tabId)
  const bBindings = stableJsonIndexKind(b.bindings, (r) => r.leafId)
  const aBindings = stableJsonIndexKind(a.bindings, (r) => r.leafId)
  const bFiles = stableJsonIndexKind(b.editorFiles, (f) =>
    ownedEditorFileId(f.filePath, '', f.runtimeEnvironmentId)
  )
  const aFiles = stableJsonIndexKind(a.editorFiles, (f) =>
    ownedEditorFileId(f.filePath, '', f.runtimeEnvironmentId)
  )
  const bBrowsers = stableJsonIndexKind(b.browserTabs, (t) => t.id)
  const aBrowsers = stableJsonIndexKind(a.browserTabs, (t) => t.id)
  if (
    !bTabs ||
    !aTabs ||
    !bTrees ||
    !aTrees ||
    !bBindings ||
    !aBindings ||
    !bFiles ||
    !aFiles ||
    !bBrowsers ||
    !aBrowsers
  ) {
    return { key, change: 'layout', layout: after }
  }
  const tabs = stableJsonDiffKind(bTabs, aTabs, true)
  const paneTrees = stableJsonDiffKind(bTrees, aTrees, false)
  const bindings = stableJsonDiffKind(bBindings, aBindings, false)
  const editorFiles = stableJsonDiffKind(bFiles, aFiles, true)
  const browserTabs = stableJsonDiffKind(bBrowsers, aBrowsers, true)
  const changes: WorkspaceLayoutRecordChanges = {
    ...(stableJson(b.workspace) !== stableJson(a.workspace) ? { workspace: a.workspace } : {}),
    ...(tabs ? { tabs } : {}),
    ...(paneTrees ? { paneTrees } : {}),
    ...(bindings ? { bindings } : {}),
    ...(editorFiles ? { editorFiles } : {}),
    ...(browserTabs ? { browserTabs } : {})
  }
  return Object.keys(changes).length > 0 ? { key, change: 'records', ...changes } : null
}

function baseLayout(
  worktreeId: string,
  overrides?: Partial<PublishedWorkspaceLayout>
): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups: [{ id: 'g1', tabIds: ['t1', 't2'] }],
    tabs: [
      {
        id: 't1',
        kind: 'terminal',
        entityId: 't1',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 1,
        customTitle: null,
        color: null,
        terminal: {
          root: {
            type: 'split',
            direction: 'vertical',
            ratio: 0.5,
            first: { type: 'leaf', leafId: 'l1' },
            second: { type: 'leaf', leafId: 'l2' }
          },
          panes: [
            { leafId: 'l1', ptyId: 'pty-1', ptyGeneration: 1, title: 'Shell 1' },
            { leafId: 'l2', title: 'Unbound Pane' }
          ]
        }
      },
      {
        id: 't2',
        kind: 'terminal',
        entityId: 't2',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 2,
        customTitle: null,
        color: null,
        terminal: {
          root: { type: 'leaf', leafId: 'l3' },
          panes: [{ leafId: 'l3', ptyId: 'pty-3', title: 'Shell 3', liveTitle: 'Base Live' }]
        }
      }
    ],
    editorFiles: [],
    browserTabs: [],
    ...overrides
  }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'shown-workspace-layouts live-fact and structural diff oracle',
  () => {
    const priorOracleEnv = process.env[LAYOUT_CACHE_ORACLE_ENV]

    beforeEach(() => {
      process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    })

    afterEach(() => {
      if (priorOracleEnv === undefined) {
        delete process.env[LAYOUT_CACHE_ORACLE_ENV]
      } else {
        process.env[LAYOUT_CACHE_ORACLE_ENV] = priorOracleEnv
      }
    })

    it('matches full-recompute stableJson oracle across live titles, start facts, binding removal, duplicate keys, and reprojections with zero stableJson calls', () => {
      const WS = 'repo::/wt-1'
      const shown = shownLayouts()
      let projected: ProjectedLayout = { layout: baseLayout(WS) }
      const titles = new Map<string, string | null>()
      const starts = new Map<string, PaneStartFact | null>()
      const resumes = new Map<string, PaneResumeOutcome | null>()
      const launches = new Map<string, PaneLaunchStatus | null>()
      const sources: LiveFactSources = {
        liveTitle: (ptyId) => titles.get(ptyId) ?? null,
        paneStartFact: (paneKey) => starts.get(paneKey) ?? null,
        paneResumeOutcome: (paneKey) => resumes.get(paneKey) ?? null,
        paneLaunchStatus: (paneKey) => launches.get(paneKey) ?? null
      }

      let readerLayout: PublishedWorkspaceLayout | undefined

      const step = (opts: {
        liveRefs?: string[]
        reprojected?: boolean
        nextProjected?: ProjectedLayout
      }): WorkspaceLayoutRecordChange[] => {
        if (opts.nextProjected) {
          projected = opts.nextProjected
        }
        const previousLayout = shown.get(WS)?.layout
        const jsonSpy = vi.spyOn(WorkspaceLayoutLoadReport, 'stableJson')
        let changes: WorkspaceLayoutRecordChange[]
        try {
          const { removed, changed } = updateShownLayouts(
            shown,
            new Map([[WS, projected]]),
            sources,
            {
              liveRefs: new Set(opts.liveRefs ?? []),
              reprojected: opts.reprojected ?? false,
              recheckAll: false
            }
          )
          changes = diffShownWorkspaceChanges(removed, changed)
          expect(jsonSpy).toHaveBeenCalledTimes(0)
        } finally {
          jsonSpy.mockRestore()
        }
        const currentLayout = shown.get(WS)!.layout
        const oracleChange = fullRecomputeStableJsonDiff(WS, previousLayout, currentLayout)
        expect(changes).toEqual(oracleChange ? [oracleChange] : [])
        for (const change of changes) {
          readerLayout = applyWorkspaceLayoutRecordChange(readerLayout, change)
        }
        expect(stableJson(readerLayout)).toBe(stableJson(currentLayout))
        return changes
      }

      // 1. Initial layout
      step({ reprojected: true })

      // 2. Live title add on pty-1 (only tab t1 paneTree changes)
      titles.set('pty-1', 'Claude Code')
      const c2 = step({ liveRefs: ['pty-1'] })
      expect(c2).toHaveLength(1)
      expect(c2[0]!.change === 'records' && c2[0]!.paneTrees?.set?.map((t) => t.tabId)).toEqual([
        't1'
      ])

      // 3. No-op recheck with same live title emits nothing
      expect(step({ liveRefs: ['pty-1'] })).toEqual([])

      // 4. Live title update on pty-3 to match basePane.liveTitle, then clear back to null (effective liveTitle unchanged)
      titles.set('pty-3', 'Base Live')
      expect(step({ liveRefs: ['pty-3'] })).toEqual([])
      titles.set('pty-3', 'Override Live')
      expect(step({ liveRefs: ['pty-3'] })).toHaveLength(1)
      titles.set('pty-3', null)
      expect(step({ liveRefs: ['pty-3'] })).toHaveLength(1)

      // 5. Unbound pane l2 gains start status (binding added) then clears it (binding removed via bindings.removed!)
      starts.set('t1:l2', { status: 'starting' })
      const c5a = step({ liveRefs: ['t1:l2'] })
      expect(c5a[0]!.change === 'records' && c5a[0]!.bindings?.set).toEqual([
        { leafId: 'l2', status: 'starting' }
      ])
      starts.set('t1:l2', { status: 'failed', reason: 'exit 1' })
      step({ liveRefs: ['t1:l2'] })
      // Changing only failed reason must emit an updated binding record
      starts.set('t1:l2', { status: 'failed', reason: 'timeout' })
      const c5b = step({ liveRefs: ['t1:l2'] })
      expect(c5b[0]!.change === 'records' && c5b[0]!.bindings?.set).toEqual([
        { leafId: 'l2', status: 'failed', statusReason: 'timeout' }
      ])
      starts.set('t1:l2', null)
      const c5c = step({ liveRefs: ['t1:l2'] })
      expect(c5c[0]!.change === 'records' && c5c[0]!.bindings?.removed).toEqual(['l2'])

      // 6. Bound pane l1 gains resumeOutcome + launchStatus + liveTitle in same flush, changes only prompt, then clears them (keeps ptyId binding)
      titles.set('pty-1', 'Working...')
      resumes.set('t1:l1', 'restored')
      launches.set('t1:l1', { agent: 'claude', prompt: 'fix bug' })
      const c6a = step({ liveRefs: ['pty-1', 't1:l1'] })
      expect(c6a[0]!.change === 'records' && Boolean(c6a[0]!.paneTrees?.set)).toBe(true)
      expect(c6a[0]!.change === 'records' && Boolean(c6a[0]!.bindings?.set)).toBe(true)
      launches.set('t1:l1', { agent: 'claude', prompt: 'add test' })
      const c6Prompt = step({ liveRefs: ['t1:l1'] })
      expect(c6Prompt[0]!.change === 'records' && c6Prompt[0]!.bindings?.set).toEqual([
        {
          leafId: 'l1',
          ptyId: 'pty-1',
          ptyGeneration: 1,
          resumeOutcome: 'restored',
          launchStatus: { agent: 'claude', prompt: 'add test' }
        }
      ])
      resumes.set('t1:l1', null)
      launches.set('t1:l1', null)
      const c6b = step({ liveRefs: ['t1:l1'] })
      expect(c6b[0]!.change === 'records' && c6b[0]!.bindings?.removed).toBeUndefined()
      expect(c6b[0]!.change === 'records' && c6b[0]!.bindings?.set).toEqual([
        { leafId: 'l1', ptyId: 'pty-1', ptyGeneration: 1 }
      ])

      // 7. Reprojection with key-order-only difference and undefined-valued property emits no change
      const sameKeyOrder = baseLayout(WS)
      sameKeyOrder.tabs[0] = {
        color: null,
        customTitle: null,
        createdAt: 1,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        entityId: 't1',
        kind: 'terminal',
        id: 't1',
        generatedTitle: undefined,
        terminal: sameKeyOrder.tabs[0]!.terminal
      }
      expect(step({ reprojected: true, nextProjected: { layout: sameKeyOrder } })).toEqual([])

      // 8. Reprojection renaming tab t1 + reordering tabs
      const renamed = baseLayout(WS)
      renamed.tabs[0]!.customTitle = 'Renamed'
      renamed.tabs = [renamed.tabs[1]!, renamed.tabs[0]!]
      renamed.groups = [{ id: 'g1', tabIds: ['t2', 't1'] }]
      const c8 = step({ reprojected: true, nextProjected: { layout: renamed } })
      expect(c8).toHaveLength(1)
      expect(c8[0]!.change).toBe('records')

      // 9. Duplicate conflicting tab key falls back to whole 'layout' frame cleanly
      const dupBase = baseLayout(WS)
      dupBase.tabs.push({ ...dupBase.tabs[0]!, customTitle: 'Conflict' })
      const c9 = step({ reprojected: true, nextProjected: { layout: dupBase } })
      expect(c9[0]!.change).toBe('layout')
      titles.set('pty-1', 'After Conflict')
      const c9b = step({ liveRefs: ['pty-1'] })
      expect(c9b[0]!.change).toBe('layout')
    })
  }
)
