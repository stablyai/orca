// Turns the shared layout's frames into one window's frames: all of a workspace, part of it, or none.

import type { WorkspaceShare } from '../../../../shared/window-ownership/window-group-claims'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { createWindowDraftSync } from './window-layout-editor-drafts'
import type { GroupShareChange, WindowGroupShareProjector } from './window-layout-group-share'

type DrawnShare = Exclude<WorkspaceShare, { kind: 'none' }>

export function createWindowShareFrames(params: {
  readonly shareOf: (key: string) => WorkspaceShare
  readonly drawn: Set<string>
  readonly groups: WindowGroupShareProjector
  readonly drafts: ReturnType<typeof createWindowDraftSync>
  readonly getShownLayout: (key: string) => PublishedWorkspaceLayout | undefined
}) {
  const { shareOf, drawn, groups, drafts } = params
  /** The window's part of a layout, whole, with its drafts and browser state. */
  const whole = (
    key: string,
    share: DrawnShare,
    layout: PublishedWorkspaceLayout
  ): PublishedWorkspaceLayout => {
    drawn.add(key)
    if (share.kind === 'all') {
      groups.forget(key)
      return drafts.attach(key, layout)
    }
    return drafts.attach(key, groups.whole(key, layout, share.groupIds))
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
      return { ...change, layout: drafts.attach(key, change.layout) }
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
      return drop(key) ? { key, change: 'removed' } : null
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

  return { whole, drop, project, ownerChange }
}
