// Turns the shared layout's frames into one window's frames: all of a workspace, part of it, or none.

import type { WorkspaceShare } from '#shared/window-ownership/window-group-claims'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { LayoutClosedTab } from '#shared/workspace-layout/workspace-layout-model'
import type { WorkspaceLayoutRecordChange } from '#shared/workspace-layout/published-layout/workspace-layout-records'
import type { WindowCloseChanges } from './shown-workspace-layouts'
import type { createWindowDraftSync } from './window-layout-editor-drafts'
import type { GroupShareChange, WindowGroupShareProjector } from './window-layout-group-share'

type DrawnShare = Exclude<WorkspaceShare, { kind: 'none' }>

export function createWindowShareFrames(params: {
  readonly shareOf: (key: string) => WorkspaceShare
  readonly drawn: Set<string>
  readonly groups: WindowGroupShareProjector
  readonly drafts: ReturnType<typeof createWindowDraftSync>
  /** Desktop windows only; remote-server fanout omits it so private records stay off other streams. */
  readonly getClosedTerminalTabs?: (key: string) => Record<string, LayoutClosedTab> | undefined
  readonly getShownLayout: (key: string) => PublishedWorkspaceLayout | undefined
}) {
  const { shareOf, drawn, groups, drafts } = params
  const attach = (key: string, layout: PublishedWorkspaceLayout): PublishedWorkspaceLayout => {
    const closedTerminalTabs = params.getClosedTerminalTabs?.(key)
    return drafts.attach(key, closedTerminalTabs ? { ...layout, closedTerminalTabs } : layout)
  }
  /** The window's part of a layout, whole, with its drafts and browser state. */
  const whole = (
    key: string,
    share: DrawnShare,
    layout: PublishedWorkspaceLayout
  ): PublishedWorkspaceLayout => {
    drawn.add(key)
    if (share.kind === 'all') {
      groups.forget(key)
      return attach(key, layout)
    }
    return attach(key, groups.whole(key, layout, share.groupIds))
  }
  const drop = (key: string): boolean => {
    if (!drawn.delete(key)) {
      return false
    }
    groups.forget(key)
    drafts.forget(key)
    return true
  }
  const withDrafts = (key: string, result: GroupShareChange) => {
    const { change, structural } = result
    if (change?.change === 'layout') {
      return { ...change, layout: attach(key, change.layout) }
    }
    const editorDrafts = structural ? drafts.refilter(key) : undefined
    if (!editorDrafts) {
      return change
    }
    return change?.change === 'records'
      ? { ...change, editorDrafts }
      : { key, change: 'records' as const, editorDrafts }
  }
  const project = (change: WorkspaceLayoutRecordChange): WorkspaceLayoutRecordChange | null => {
    const { key } = change
    const share = shareOf(key)
    if (share.kind === 'none' || change.change === 'removed') {
      if (!drop(key)) {
        return null
      }
      return change.change !== 'removed'
        ? { key, change: 'removed', reason: 'window-transfer' }
        : { key, change: 'removed' }
    }
    if (change.change === 'layout') {
      return { key, change: 'layout', layout: whole(key, share, change.layout) }
    }
    // New to this window, or it switched between all of the workspace and part of it.
    if (!drawn.has(key) || (share.kind === 'all') === groups.has(key)) {
      const full = params.getShownLayout(key)
      return full ? { key, change: 'layout', layout: whole(key, share, full) } : null
    }
    if (share.kind === 'all') {
      return change
    }
    return withDrafts(
      key,
      groups.records(change, share.groupIds, () => params.getShownLayout(key))
    )
  }

  /** After a claim change: the window holds the flushed layout or its part of it, so send only what its part gains or loses. */
  const ownerChange = (
    key: string,
    share: DrawnShare,
    layout: PublishedWorkspaceLayout
  ): WorkspaceLayoutRecordChange | null =>
    share.kind === 'groups' && drawn.has(key)
      ? withDrafts(
          key,
          groups.has(key)
            ? groups.rediff(key, layout, share.groupIds)
            : groups.narrow(key, layout, share.groupIds)
        )
      : { key, change: 'layout', layout: whole(key, share, layout) }

  const projectAll = (
    workspaces: readonly WorkspaceLayoutRecordChange[],
    closes?: WindowCloseChanges
  ): WorkspaceLayoutRecordChange[] => {
    const filtered: WorkspaceLayoutRecordChange[] = []
    const pending = closes && new Map(closes)
    for (const change of workspaces) {
      const projected = project(change)
      if (!projected) {
        continue
      }
      const closedTerminalTabs = pending?.get(change.key)
      pending?.delete(change.key)
      filtered.push(
        projected.change === 'records' && closedTerminalTabs
          ? { ...projected, closedTerminalTabs }
          : projected
      )
    }
    // The public layout or this window's share of it may be unchanged.
    for (const [key, closedTerminalTabs] of pending ?? []) {
      if (drawn.has(key) && shareOf(key).kind !== 'none') {
        filtered.push({ key, change: 'records', closedTerminalTabs })
      }
    }
    return filtered
  }

  return { whole, drop, project, projectAll, ownerChange }
}
