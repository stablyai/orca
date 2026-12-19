import { Folder } from 'lucide-react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectSavedWorktreeCardStyle } from '@/store/appearance/worktree-card-style'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { EMPTY_WINDOW_OWNERSHIP_LOOKUP } from '../../../../../../shared/window-ownership/window-ownership-lookup'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { HostHeaderRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { lineageChildRef } from '../../../../../../shared/sidebar-list/sections/row-builders'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from '../../worktree-card-slot-fixture-seeds'
import { buildLineageRowProjection } from '../listing/lineage-row-projection'
import type { RenderRow } from '../listing/render-row'
import { HostSectionHeader } from './HostSectionHeader'
import { getProjectGroupHeaderPaddingLeft, HOST_SECTION_SPINE_X } from './indentation'
import { renderWorktreeItemRow, type WorktreeItemRowContext } from './item-row'
import { LineageGuides } from './lineage-guides'

const base: HostHeaderRow = {
  type: 'host-header',
  key: 'host:runtime:vm',
  hostId: 'runtime:vm',
  kind: 'runtime',
  label: 'feature-login VM',
  detail: 'Orca server',
  health: 'available',
  collapsed: false,
  count: 1
}

const rows: HostHeaderRow[] = [
  {
    ...base,
    key: 'local',
    hostId: 'local',
    kind: 'local',
    label: 'Local Mac',
    detail: 'This computer',
    health: 'local',
    count: 6
  },
  { ...base, key: 'c', label: 'prod-gpu-01', detail: 'SSH', collapsed: true, count: 4 },
  {
    ...base,
    key: 'b',
    label: 'staging-box',
    detail: 'Update required',
    health: 'blocked',
    count: 2
  },
  base,
  { ...base, key: 'p', health: 'provisioning', vmState: 'provisioning' },
  { ...base, key: 's', health: 'suspended', vmState: 'suspended' },
  { ...base, key: 'w', health: 'waking', vmState: 'waking' },
  { ...base, key: 'f', health: 'error', vmState: 'resume_failed' },
  { ...base, key: 'x', health: 'error', vmState: 'provision_failed' },
  { ...base, key: 'd', health: 'disconnected' }
]

export const vmLifecycle = defineFixture({
  width: 280,
  render: () => (
    <div className="flex flex-col gap-0.5 bg-worktree-sidebar py-2 pl-1">
      {rows.map((row) => (
        <HostSectionHeader key={row.key} row={row} onToggle={() => undefined} />
      ))}
    </div>
  )
})

const now = Date.now()
const hierarchySeeds: WorkspaceSeed[] = [
  { id: 'wt-local-main', name: 'fix-sidebar-host-project', agents: [] },
  { id: 'wt-local-child', name: 'follow-up-tests', agents: [] },
  { id: 'wt-remote-api', name: 'feat/api-v2', agents: [] }
]
const localMain = makeWorktree(hierarchySeeds[0], now)
const localChild = makeWorktree(hierarchySeeds[1], now)
const remoteApi = makeWorktree(hierarchySeeds[2], now)

const hierarchyRows: RenderRow[] = [
  {
    type: 'host-header',
    key: 'host:local',
    hostId: 'local',
    kind: 'local',
    label: 'Local Mac',
    detail: 'This computer',
    health: 'local',
    collapsed: false,
    count: 2
  },
  {
    type: 'header',
    key: 'repo:orca',
    label: 'orca',
    count: 2,
    projectGroupDepth: 0,
    icon: { kind: 'project' }
  },
  {
    type: 'item',
    rowKey: localMain.id,
    sectionKey: 'repo:orca',
    worktree: localMain,
    repo: FIXTURE_REPO,
    depth: 0,
    groupDepth: 0,
    isLastLineageChild: false,
    lineageChildCount: 1,
    lineageChildRefs: [lineageChildRef(localChild, FIXTURE_REPO)],
    lineageGroupKey: localMain.id,
    lineageCollapsed: false
  },
  {
    type: 'item',
    rowKey: localChild.id,
    sectionKey: 'repo:orca',
    worktree: localChild,
    repo: FIXTURE_REPO,
    depth: 1,
    groupDepth: 0,
    isLastLineageChild: true,
    lineageChildCount: 0,
    lineageChildRefs: [],
    lineageCollapsed: false
  },
  {
    ...base,
    key: 'host:ssh:ubuntu-home',
    hostId: 'ssh:ubuntu-home',
    kind: 'ssh',
    label: 'ubuntu-home',
    detail: 'SSH',
    health: 'available',
    collapsed: false,
    count: 1
  },
  {
    type: 'header',
    key: 'group:work',
    label: 'work-group',
    count: 1,
    projectGroupDepth: 0,
    icon: { kind: 'project' }
  },
  {
    type: 'header',
    key: 'repo:backend',
    label: 'backend-service',
    count: 1,
    projectGroupDepth: 1,
    icon: { kind: 'project' }
  },
  {
    type: 'item',
    rowKey: remoteApi.id,
    sectionKey: 'repo:backend',
    worktree: remoteApi,
    repo: FIXTURE_REPO,
    depth: 0,
    groupDepth: 1,
    isLastLineageChild: false,
    lineageChildCount: 0,
    lineageChildRefs: [],
    lineageCollapsed: false
  },
  {
    ...base,
    key: 'host:ssh:build-box',
    hostId: 'ssh:build-box',
    kind: 'ssh',
    label: 'build-box',
    detail: 'SSH',
    health: 'available',
    collapsed: true,
    count: 5
  }
]

const noop = (): void => {}
const itemCtxBase: Omit<WorktreeItemRowContext, 'settings'> = {
  defaultHostId: LOCAL_EXECUTION_HOST_ID,
  ownershipIndex: EMPTY_WINDOW_OWNERSHIP_LOOKUP,
  groupBy: 'repo',
  multipleProjects: true,
  groupKeyByRowKey: new Map(),
  groupIndexByRowKey: new Map(),
  agentSendTargetWorktreeId: null,
  worktreeDragState: {
    draggingWorktreeId: null,
    sourceGroupKey: null,
    dropIndex: null,
    dropIndicatorY: null,
    previewOffsetsByWorktreeId: new Map(),
    pointerY: null,
    lineageDropTargetIdentity: null
  },
  nativeLineageDropTargetIdentity: null,
  activeWorktreeId: localMain.id,
  activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
  currentWorktreeId: localMain.id,
  highlightedRevealRowKey: null,
  selectedWorktreeIds: new Set(),
  selectedWorktrees: [],
  getActiveSurfaceVariant: () => 'primary',
  getLineageToggleHandler: () => noop,
  onSelectionGesture: () => false,
  onContextMenuSelect: () => [],
  onImmediateActivate: noop,
  onRowClickCapture: noop,
  onRowPointerDown: noop,
  onCardDragStart: noop,
  onCardDragEnd: noop
}

function HostHierarchyPreview(): React.JSX.Element {
  const settings = useAppStoreKey('settings')
  const v2 = selectSavedWorktreeCardStyle(settings) === 'v2'
  const projection = buildLineageRowProjection(hierarchyRows, 'repo', true, !v2, { v2 })
  const itemCtx: WorktreeItemRowContext = { ...itemCtxBase, settings }

  return (
    <div className="bg-worktree-sidebar py-2 pl-1 text-worktree-sidebar-foreground">
      {hierarchyRows.map((row, index) => {
        if (row.type === 'host-header') {
          return (
            <div
              key={row.key}
              className={
                index > 0
                  ? 'relative pt-1 before:pointer-events-none before:absolute before:inset-x-2 before:top-0.5 before:h-px before:bg-worktree-sidebar-border'
                  : 'relative'
              }
            >
              <HostSectionHeader row={row} onToggle={noop} />
            </div>
          )
        }
        const hostInset = projection.hostSectionLayout.getRowHostInset(index)
        if (row.type === 'header') {
          return (
            <div key={row.key} className="relative" style={{ paddingLeft: hostInset }}>
              {hostInset > 0 ? (
                <span
                  aria-hidden="true"
                  data-worktree-host-spine=""
                  className="pointer-events-none absolute inset-y-0 w-px"
                  style={{ left: HOST_SECTION_SPINE_X }}
                />
              ) : null}
              <div
                className="flex h-7 items-center gap-1.5 text-[13px] font-semibold"
                style={{
                  paddingLeft: getProjectGroupHeaderPaddingLeft(row.projectGroupDepth ?? 0)
                }}
              >
                <Folder className="size-3.5 text-muted-foreground" />
                <span className="truncate">{row.label}</span>
              </div>
            </div>
          )
        }
        if (row.type === 'item') {
          const frame = projection.frames[index]
          return (
            <div
              key={row.rowKey}
              className="relative"
              data-worktree-lineage-row={frame.guides ? '' : undefined}
              style={{ paddingTop: frame.before, paddingBottom: frame.closing + frame.after }}
            >
              {hostInset > 0 ? (
                <span
                  aria-hidden="true"
                  data-worktree-host-spine=""
                  className="pointer-events-none absolute inset-y-0 w-px"
                  style={{ left: HOST_SECTION_SPINE_X }}
                />
              ) : null}
              {frame.guides ? (
                <LineageGuides guides={frame.guides} before={frame.before} hidden={false} />
              ) : null}
              <div className="relative">{renderWorktreeItemRow(itemCtx, row, frame)}</div>
            </div>
          )
        }
        return null
      })}
    </div>
  )
}

export const hostHierarchy = defineFixture({
  width: 280,
  setup: () => {
    seedWorkspaces(hierarchySeeds, now)
    useAppStore.setState({
      settings: {
        ...getDefaultSettings('/home/fixture'),
        experimentalNewWorktreeCardStyle: true
      },
      worktreeCardProperties: ['status', 'branch']
    })
  },
  render: () => <HostHierarchyPreview />
})
