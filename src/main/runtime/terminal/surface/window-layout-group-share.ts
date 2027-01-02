// Per-window projection of workspaces the window draws only some groups of.

import { projectLayoutGroups } from '#shared/workspace-layout/client-views/workspace-layout-group-projection'
import type { EditorDraft } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import {
  diffPublishedLayouts,
  indexPublishedLayout,
  type IndexedLayoutRecords,
  type LayoutRecordChanges,
  type WorkspaceLayoutRecordChange,
  type WorkspaceLayoutRecordChanges
} from '#shared/workspace-layout/published-layout/workspace-layout-records'
import { ownedEditorFileId } from '#shared/workspace-session/workspace-session-pane-ownership'
import type { WorkspaceBrowserHydration } from './workspace-layout-stream-hydration'

function sameGroups(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a === b || (a.size === b.size && [...a].every((id) => b.has(id)))
}

type RecordsChange = Extract<WorkspaceLayoutRecordChange, { change: 'records' }>

type GroupView = {
  readonly groups: ReadonlySet<string>
  /** Every tab of the workspace at the last projection; a change naming another one is structural. */
  readonly known: ReadonlySet<string>
  readonly tabs: ReadonlySet<string>
  readonly leavesByTab: Map<string, readonly string[]>
  readonly leaves: Set<string>
  /** Editor file record keys, which are also the draft keys. */
  readonly files: ReadonlySet<string>
  readonly browserTabs: ReadonlySet<string>
  /** What the window holds; null when its records repeat a key, so it only goes whole. */
  readonly sent: IndexedLayoutRecords | null
}

export type GroupShareChange = {
  readonly change: WorkspaceLayoutRecordChange | null
  /** The visible files may have changed, so the window's drafts need refiltering. */
  readonly structural: boolean
}

/** Names the other windows' files too: a tab that went there was not closed. */
function windowPart(
  full: PublishedWorkspaceLayout,
  groups: ReadonlySet<string>,
  equalizeSplits: boolean
): PublishedWorkspaceLayout {
  const others = full.groups.flatMap(({ id }) => (groups.has(id) ? [] : [id]))
  return {
    ...projectLayoutGroups(full, groups, equalizeSplits),
    filesInOtherWindows: projectLayoutGroups(full, new Set(others)).editorFiles.map(
      (file) => file.filePath
    )
  }
}

function viewOf(
  full: PublishedWorkspaceLayout,
  groups: ReadonlySet<string>,
  projected: PublishedWorkspaceLayout
): GroupView {
  const leavesByTab = new Map<string, readonly string[]>()
  const leaves = new Set<string>()
  for (const tab of projected.tabs) {
    if (tab.terminal) {
      const ids = tab.terminal.panes.map((pane) => pane.leafId)
      leavesByTab.set(tab.id, ids)
      for (const id of ids) {
        leaves.add(id)
      }
    }
  }
  return {
    groups,
    known: new Set(full.tabs.map((tab) => tab.id)),
    tabs: new Set(projected.tabs.map((tab) => tab.id)),
    leavesByTab,
    leaves,
    files: new Set(
      projected.editorFiles.map((file) =>
        ownedEditorFileId(file.filePath, '', file.runtimeEnvironmentId)
      )
    ),
    browserTabs: new Set(projected.browserTabs.map((tab) => tab.id)),
    sent: indexPublishedLayout(projected)
  }
}

/** Only bindings, titles and statuses of tabs already known: the frequent changes. */
function isRecordOnly(change: RecordsChange, view: GroupView): boolean {
  if (change.workspace || change.editorFiles || change.browserTabs) {
    return false
  }
  const { tabs, paneTrees } = change
  if (tabs && (tabs.order || tabs.removed || tabs.set?.some((tab) => !view.known.has(tab.id)))) {
    return false
  }
  return (
    !paneTrees ||
    ((paneTrees.set ?? []).every((tree) => view.known.has(tree.tabId)) &&
      (paneTrees.removed ?? []).every((id) => view.known.has(id)))
  )
}

function keep<T>(
  changes: LayoutRecordChanges<T> | undefined,
  shows: (record: T) => boolean,
  held: (key: string) => boolean
): LayoutRecordChanges<T> | undefined {
  if (!changes) {
    return undefined
  }
  const set = changes.set?.filter(shows) ?? []
  const removed = changes.removed?.filter(held) ?? []
  if (set.length === 0 && removed.length === 0) {
    return undefined
  }
  return { ...(set.length ? { set } : {}), ...(removed.length ? { removed } : {}) }
}

/** Keep the window's copy current so the next structural change diffs against what it holds. */
function applySent<T>(
  sent: { readonly order: string[]; readonly byKey: Map<string, T> },
  changes: LayoutRecordChanges<T> | undefined,
  keyOf: (record: T) => string
): void {
  if (!changes) {
    return
  }
  const { byKey } = sent
  for (const key of changes.removed ?? []) {
    if (byKey.delete(key)) {
      sent.order.splice(sent.order.indexOf(key), 1)
    }
  }
  for (const record of changes.set ?? []) {
    const key = keyOf(record)
    if (!byKey.has(key)) {
      sent.order.push(key)
    }
    byKey.set(key, record)
  }
}

export class WindowGroupShareProjector {
  private readonly views = new Map<string, GroupView>()

  constructor(private readonly equalizeSplits: () => boolean = () => true) {}

  has(key: string): boolean {
    return this.views.has(key)
  }

  groupsOf(key: string): ReadonlySet<string> | undefined {
    return this.views.get(key)?.groups
  }

  forget(key: string): void {
    this.views.delete(key)
  }

  /** The window gets the projection whole. */
  whole(
    key: string,
    full: PublishedWorkspaceLayout,
    groups: ReadonlySet<string>
  ): PublishedWorkspaceLayout {
    const projected = windowPart(full, groups, this.equalizeSplits())
    this.views.set(key, viewOf(full, groups, projected))
    return projected
  }

  /** The window drew `full` whole and now draws only `groups` of it. */
  narrow(
    key: string,
    full: PublishedWorkspaceLayout,
    groups: ReadonlySet<string>
  ): GroupShareChange {
    this.views.set(key, viewOf(full, new Set(full.groups.map((group) => group.id)), full))
    return this.rediff(key, full, groups)
  }

  /** Re-project the current layout and send the window what changed in its part. */
  rediff(
    key: string,
    full: PublishedWorkspaceLayout,
    groups: ReadonlySet<string>
  ): GroupShareChange {
    const before = this.views.get(key)
    const projected = windowPart(full, groups, this.equalizeSplits())
    const after = viewOf(full, groups, projected)
    this.views.set(key, after)
    // A tab that was another window's arrives whole, so its drafts and browser state come with it.
    const arrived = [...after.tabs].some((id) => before?.known.has(id) && !before.tabs.has(id))
    if (!before || arrived) {
      return { change: { key, change: 'layout', layout: projected }, structural: true }
    }
    return {
      change: diffPublishedLayouts(key, before.sent, after.sent, projected),
      structural: true
    }
  }

  /** Filter a change for a workspace the window already draws part of. */
  records(
    change: RecordsChange,
    groups: ReadonlySet<string>,
    full: () => PublishedWorkspaceLayout | undefined
  ): GroupShareChange {
    const view = this.views.get(change.key)
    if (!view || !sameGroups(view.groups, groups) || !isRecordOnly(change, view)) {
      const layout = full()
      return layout ? this.rediff(change.key, layout, groups) : { change: null, structural: false }
    }
    const held =
      <K extends 'tabs' | 'paneTrees' | 'bindings' | 'editorDrafts'>(kind: K) =>
      (id: string) =>
        view.sent?.[kind].byKey.has(id) ?? true
    const filtered: WorkspaceLayoutRecordChanges = {}
    const tabs = keep(change.tabs, (tab) => view.tabs.has(tab.id), held('tabs'))
    const paneTrees = keep(change.paneTrees, (tree) => view.tabs.has(tree.tabId), held('paneTrees'))
    if (paneTrees) {
      // A moved pane can reach its destination earlier in the frame than it leaves its source.
      for (const id of paneTrees.removed ?? []) {
        this.dropLeaves(view, id)
      }
      for (const tree of paneTrees.set ?? []) {
        this.dropLeaves(view, tree.tabId)
      }
      for (const tree of paneTrees.set ?? []) {
        const ids = tree.panes.map((pane) => pane.leafId)
        view.leavesByTab.set(tree.tabId, ids)
        for (const id of ids) {
          view.leaves.add(id)
        }
      }
      filtered.paneTrees = paneTrees
    }
    const bindings = keep(change.bindings, (b) => view.leaves.has(b.leafId), held('bindings'))
    const drafts = keep(change.editorDrafts, (d) => view.files.has(d.key), held('editorDrafts'))
    if (tabs) {
      filtered.tabs = tabs
    }
    if (bindings) {
      filtered.bindings = bindings
    }
    if (drafts) {
      filtered.editorDrafts = drafts
    }
    if (Object.keys(filtered).length === 0) {
      return { change: null, structural: false }
    }
    if (view.sent) {
      applySent(view.sent.tabs, tabs, (tab) => tab.id)
      applySent(view.sent.paneTrees, paneTrees, (tree) => tree.tabId)
      applySent(view.sent.bindings, bindings, (binding) => binding.leafId)
      applySent(view.sent.editorDrafts, drafts, (draft) => draft.key)
    }
    return { change: { key: change.key, change: 'records', ...filtered }, structural: false }
  }

  /** The window's view for `groups` now: its last projection, or a fresh one when its share moved since. */
  private viewFor(
    key: string,
    groups: ReadonlySet<string>,
    full: PublishedWorkspaceLayout | undefined
  ): GroupView | undefined {
    const view = this.views.get(key)
    if (view && sameGroups(view.groups, groups)) {
      return view
    }
    return full ? viewOf(full, groups, windowPart(full, groups, this.equalizeSplits())) : view
  }

  drafts(
    key: string,
    drafts: Record<string, EditorDraft> | undefined,
    groups: ReadonlySet<string>,
    full: PublishedWorkspaceLayout | undefined
  ): Record<string, EditorDraft> | undefined {
    const view = this.viewFor(key, groups, full)
    if (!view || !drafts) {
      return drafts
    }
    const kept = Object.entries(drafts).filter(([file]) => view.files.has(file))
    return kept.length > 0 ? Object.fromEntries(kept) : undefined
  }

  browserHydration(
    key: string,
    hydration: WorkspaceBrowserHydration | undefined,
    groups: ReadonlySet<string>,
    full: PublishedWorkspaceLayout | undefined
  ): WorkspaceBrowserHydration | undefined {
    const view = this.viewFor(key, groups, full)
    if (!view || !hydration) {
      return hydration
    }
    const pick = <T>(map: Record<string, T> | undefined) =>
      map && Object.fromEntries(Object.entries(map).filter(([id]) => view.browserTabs.has(id)))
    return {
      browserTabStates: pick(hydration.browserTabStates),
      browserPagesByWorkspace: pick(hydration.browserPagesByWorkspace)
    }
  }

  private dropLeaves(view: GroupView, tabId: string): void {
    for (const id of view.leavesByTab.get(tabId) ?? []) {
      view.leaves.delete(id)
    }
    view.leavesByTab.delete(tabId)
  }
}
