// Keep what main's layout holds but never saves (editor tab views, empty split groups) in memory through partition applies and tab moves.

import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  savedSessionPartitionIds,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import {
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import {
  isMarkdownPreviewOwnedBy,
  parseMarkdownPreviewFileId
} from '../../../../shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { LayoutEditorView } from '../../../../shared/workspace-layout/editor-tabs/layout-editor-view'
import type {
  WorkspaceLayout,
  WorkspaceLayoutModel
} from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { StoreRuntimeState } from '../store-runtime-state'
import {
  heldEmptyGroupsOf,
  placeHeldEmptyGroups,
  type HeldEmptyGroup
} from '../../../../shared/workspace-layout/tab-groups/held-empty-groups'
import type { WorkspaceLayoutLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'

/** One workspace's unsaved layout: views by tab id, and its empty groups. */
export type WorkspaceHeldLayout = {
  readonly views?: Readonly<Record<string, LayoutEditorView>>
  readonly emptyGroups?: readonly HeldEmptyGroup[]
}

export type PartitionHeldLayout = Readonly<Record<string, WorkspaceHeldLayout>>

type ViewsRuntime = Pick<StoreRuntimeState, 'heldLayouts'>

export function partitionHeldLayoutOf(
  runtime: ViewsRuntime,
  hostId: WorkspaceSessionPartitionId
): PartitionHeldLayout {
  return runtime.heldLayouts.get(hostId) ?? {}
}

export function heldLayoutOfModel(model: WorkspaceLayoutModel): PartitionHeldLayout {
  const held: Record<string, WorkspaceHeldLayout> = {}
  for (const [key, workspace] of Object.entries(model.workspaces)) {
    const views =
      workspace.editorViews && Object.keys(workspace.editorViews).length > 0
        ? workspace.editorViews
        : undefined
    const placed = heldEmptyGroupsOf(workspace)
    const emptyGroups = placed.length > 0 ? placed : undefined
    if (views || emptyGroups) {
      held[key] = { ...(views ? { views } : {}), ...(emptyGroups ? { emptyGroups } : {}) }
    }
  }
  return held
}

/** Only a lone chooser can outlive every saved record of its workspace. */
export const isLoneChooser = (entry: WorkspaceHeldLayout | undefined): boolean =>
  Boolean(entry?.emptyGroups?.[0] && !entry.emptyGroups[0].split)

/** A load context reading the partition's held views and empty groups. */
export function heldLayoutLoadContext(
  held: PartitionHeldLayout | undefined
): Pick<WorkspaceLayoutLoadContext, 'editorViewsOf' | 'emptyGroupsOf' | 'emptyGroupKeys'> {
  return {
    editorViewsOf: (key) => held?.[key]?.views,
    emptyGroupsOf: (key) => held?.[key]?.emptyGroups,
    emptyGroupKeys: () =>
      Object.entries(held ?? {}).flatMap(([key, entry]) => (isLoneChooser(entry) ? [key] : []))
  }
}

/** Removed workspaces' held layouts go with them: a lone chooser has no saved record to notice by.
 *  True when any went. */
export function forgetHeldLayouts(
  runtime: ViewsRuntime,
  removed: (hostId: WorkspaceSessionPartitionId, key: string) => boolean
): boolean {
  let forgot = false
  for (const [hostId, partition] of runtime.heldLayouts) {
    const kept = Object.entries(partition).filter(([key]) => !removed(hostId, key))
    if (kept.length < Object.keys(partition).length) {
      forgot = true
      runtime.heldLayouts.set(hostId, Object.fromEntries(kept))
    }
  }
  return forgot
}

/** Removed worktrees' held layouts in one partition, under either key a session names them by. */
export function forgetHeldWorktrees(
  runtime: ViewsRuntime,
  hostId: WorkspaceSessionPartitionId,
  worktreeIds: Iterable<string>
): boolean {
  const keys = new Set([...worktreeIds].flatMap((id) => [id, worktreeWorkspaceKey(id)]))
  return forgetHeldLayouts(runtime, (heldHostId, key) => heldHostId === hostId && keys.has(key))
}

/** Restore only if no later keep replaced this partition's views. */
export function keepPartitionHeldLayout(
  runtime: ViewsRuntime,
  hostId: WorkspaceSessionPartitionId,
  views: PartitionHeldLayout
): () => void {
  const before = runtime.heldLayouts.get(hostId) ?? {}
  runtime.heldLayouts.set(hostId, views)
  return () => {
    if (runtime.heldLayouts.get(hostId) === views) {
      runtime.heldLayouts.set(hostId, before)
    }
  }
}

/** Follow moved/rekeyed tabs and drop removed ones; preserve untouched identity for pending rollbacks. */
export function refileHeldLayouts(
  runtime: Pick<StoreRuntimeState, 'heldLayouts' | 'state'>
): ReadonlySet<WorkspaceSessionPartitionId> {
  if (runtime.heldLayouts.size === 0) {
    return new Set()
  }
  type Editable = Record<
    string,
    { views: Record<string, LayoutEditorView>; emptyGroups?: readonly HeldEmptyGroup[] }
  >
  const edited = new Map<WorkspaceSessionPartitionId, Editable>()
  const editable = (hostId: WorkspaceSessionPartitionId) => {
    let partition = edited.get(hostId)
    if (!partition) {
      const current = runtime.heldLayouts.get(hostId) ?? {}
      partition = Object.fromEntries(
        Object.entries(current).map(([key, held]) => [key, { ...held, views: { ...held.views } }])
      )
      edited.set(hostId, partition)
    }
    return partition
  }
  const strays: [string, LayoutEditorView][] = []
  for (const [hostId, partition] of runtime.heldLayouts) {
    const session = sessionOf(runtime, hostId)
    for (const [key, held] of Object.entries(partition)) {
      // A removed repo's or folder's empty groups go with it; others go when their anchor closed.
      if (held.emptyGroups && !workspaceListed(runtime.state, key)) {
        delete editable(hostId)[key]!.emptyGroups
      } else if (held.emptyGroups) {
        const { kept } = placeHeldEmptyGroups(savedGroupsOf(session, key), held.emptyGroups)
        if (kept.length !== held.emptyGroups.length) {
          const entry = editable(hostId)[key]!
          if (kept.length > 0) {
            entry.emptyGroups = kept
          } else {
            delete entry.emptyGroups
          }
        }
      }
      for (const [tabId, view] of Object.entries(held.views ?? {})) {
        const tab = heldEditorTab(session, key, tabId)
        const owned = withPreviewOwner(view, tab, key)
        if (!tab) {
          strays.push([tabId, view])
          delete editable(hostId)[key]?.views[tabId]
        } else if (owned !== view) {
          editable(hostId)[key]!.views[tabId] = owned
        }
      }
    }
  }
  for (const [tabId, view] of strays) {
    const places = placesHolding(runtime, tabId)
    const place = places.length === 1 ? places[0] : undefined
    const holder = place && (edited.get(place.hostId) ?? runtime.heldLayouts.get(place.hostId))
    if (place && !holder?.[place.key]?.views?.[tabId]) {
      const partition = editable(place.hostId)
      const entry = partition[place.key]
      const tab = heldEditorTab(sessionOf(runtime, place.hostId), place.key, tabId)
      const owned = withPreviewOwner(view, tab, place.key)
      partition[place.key] = { ...entry, views: { ...entry?.views, [tabId]: owned } }
    }
  }
  for (const [hostId, partition] of edited) {
    const kept: Record<string, WorkspaceHeldLayout> = {}
    for (const [key, { views, emptyGroups }] of Object.entries(partition)) {
      const hasViews = Object.keys(views).length > 0
      if (hasViews || emptyGroups) {
        kept[key] = { ...(hasViews ? { views } : {}), ...(emptyGroups ? { emptyGroups } : {}) }
      }
    }
    if (Object.keys(kept).length === 0) {
      runtime.heldLayouts.delete(hostId)
    } else {
      runtime.heldLayouts.set(hostId, kept)
    }
  }
  return new Set(edited.keys())
}

function sessionOf(
  runtime: Pick<StoreRuntimeState, 'state'>,
  hostId: WorkspaceSessionPartitionId
): WorkspaceSessionState | undefined {
  return hostId === LOCAL_EXECUTION_HOST_ID
    ? runtime.state.workspaceSession
    : runtime.state.workspaceSessionsByHostId?.[hostId]
}

/** Whether the catalog still lists the workspace a held layout's key names. */
function workspaceListed(state: StoreRuntimeState['state'], key: string): boolean {
  const scope = parseWorkspaceKey(key) ?? { type: 'worktree' as const, worktreeId: key }
  if (scope.type === 'folder') {
    return (state.folderWorkspaces ?? []).some((folder) => folder.id === scope.folderWorkspaceId)
  }
  const repoId = getRepoIdFromWorktreeId(scope.worktreeId)
  return state.repos.some((repo) => repo.id === repoId)
}

function savedGroupsOf(session: WorkspaceSessionState | undefined, key: string): WorkspaceLayout {
  const groupLayout = session?.tabGroupLayouts?.[key]
  return {
    worktreeId: key,
    tabs: [],
    groups: (session?.tabGroups?.[key] ?? []).map(({ id, tabOrder }) => ({ id, tabOrder })),
    ...(groupLayout ? { groupLayout } : {})
  }
}

function heldEditorTab(
  session: WorkspaceSessionState | undefined,
  key: string,
  tabId: string
): Tab | undefined {
  return session?.unifiedTabs?.[key]?.find(
    (tab) => tab.id === tabId && tab.contentType !== 'terminal'
  )
}

/** A renamed workspace's preview ids follow it; the view held for one still names the old owner. */
function withPreviewOwner(view: LayoutEditorView, tab: Tab | undefined, key: string) {
  const owner =
    view.view.mode === 'markdown-preview' &&
    tab &&
    !isMarkdownPreviewOwnedBy(tab.entityId, view.file.worktreeId ?? key)
      ? parseMarkdownPreviewFileId(tab.entityId)?.worktreeId
      : undefined
  return owner ? { ...view, file: { ...view.file, worktreeId: owner } } : view
}

function placesHolding(
  runtime: Pick<StoreRuntimeState, 'state'>,
  tabId: string
): { hostId: WorkspaceSessionPartitionId; key: string }[] {
  const hostIds = savedSessionPartitionIds(runtime.state.workspaceSessionsByHostId)
  return [...hostIds].flatMap((hostId) => {
    const session = sessionOf(runtime, hostId)
    return Object.keys(session?.unifiedTabs ?? {})
      .filter((key) => heldEditorTab(session, key, tabId))
      .map((key) => ({ hostId, key }))
  })
}
