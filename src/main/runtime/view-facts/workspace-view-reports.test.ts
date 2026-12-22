import { describe, expect, it } from 'vitest'
import { WorkspaceViewReports } from './workspace-view-reports'

const windowView = {
  activeGroupId: 'g-window',
  editorFiles: { 'file-a': { isDirty: true as const } }
}
const secondWindowView = {
  activeGroupId: 'g-window-2',
  editorFiles: { 'file-c': { isDirty: true as const } }
}
const desktopView = {
  activeGroupId: 'g-desktop',
  editorFiles: { 'file-b': { isDirty: true as const } }
}

describe('workspace view report precedence', () => {
  it('keeps the host window over a newer paired-desktop report, selection and dirty set alike', () => {
    const reports = new WorkspaceViewReports()
    reports.recordWindow(1, 'gen-1', { ws: windowView })
    reports.reportFromClient('desktop', {}, { ws: desktopView })
    expect(reports.viewOf('ws', true)).toEqual({ view: windowView, fromWindow: true })
    expect(reports.groupFor('ws', true, () => 'g-saved')).toBe('g-window')
  })

  it("uses the desktop's report when the host has no window", () => {
    const reports = new WorkspaceViewReports()
    reports.recordWindow(1, 'gen-1', { ws: windowView })
    reports.reportFromClient('desktop', {}, { ws: desktopView })
    expect(reports.viewOf('ws', false)).toEqual({ view: desktopView, fromWindow: false })
  })

  it('falls through to the desktop for a workspace the window has not reported', () => {
    const reports = new WorkspaceViewReports()
    reports.recordWindow(1, 'gen-1', { other: windowView })
    reports.reportFromClient('desktop', { ws: 'g-desktop' }, undefined)
    expect(reports.viewOf('ws', true)?.view.activeGroupId).toBe('g-desktop')
    // A new window generation has reported nothing yet.
    reports.recordWindow(1, 'gen-2', {})
    expect(reports.viewOf('other', true)).toBeNull()
    expect(reports.groupFor('other', true, () => 'g-saved')).toBe('g-saved')
  })

  it('merges workspace views per window and resets or drops only the affected window', () => {
    const reports = new WorkspaceViewReports()
    reports.recordWindow(1, 'gen-1', { wsA: windowView })
    reports.recordWindow(2, 'gen-2', { wsB: secondWindowView })

    expect(reports.viewOf('wsA', true)).toEqual({ view: windowView, fromWindow: true })
    expect(reports.viewOf('wsB', true)).toEqual({ view: secondWindowView, fromWindow: true })
    expect(reports.windowIdFor('wsA')).toBe(1)
    expect(reports.windowIdFor('wsB')).toBe(2)

    // Window 2 reloading clears only window 2's workspaces; window 1 stays intact.
    const reloaded = reports.recordWindow(2, 'gen-2b', {})
    expect(reloaded.reset).toBe(true)
    expect(reloaded.changedWorkspaces).toEqual(['wsB'])
    expect(reports.viewOf('wsA', true)).toEqual({ view: windowView, fromWindow: true })
    expect(reports.viewOf('wsB', true)).toBeNull()

    // Overlapping workspace: explicit ownerWindowId wins even after another window reports later.
    reports.recordWindow(2, 'gen-2b', { wsA: secondWindowView, wsB: secondWindowView })
    expect(reports.viewOf('wsA', true)?.view.activeGroupId).toBe('g-window-2')
    expect(reports.viewOf('wsA', true, 1)?.view.activeGroupId).toBe('g-window')

    // Closing window 2 restores window 1's view for wsA and clears wsB.
    expect(reports.dropWindow(2).sort()).toEqual(['wsA', 'wsB'])
    expect(reports.viewOf('wsA', true)).toEqual({ view: windowView, fromWindow: true })
    expect(reports.viewOf('wsB', true)).toBeNull()
  })

  it('excludes unchanged workspaces when another window reports identical views while preserving window tracking', () => {
    const reports = new WorkspaceViewReports()
    reports.recordWindow(1, 'gen-1', { wsA: windowView, wsB: secondWindowView })
    const identicalCopy = {
      activeGroupId: 'g-window',
      editorFiles: { 'file-a': { isDirty: true as const } }
    }
    const res = reports.recordWindow(2, 'gen-2', {
      wsA: identicalCopy,
      wsB: windowView
    })
    expect(res.reset).toBe(true)
    expect(res.changedWorkspaces).toEqual(['wsB'])
    expect(reports.viewOf('wsA', true)?.view).toBe(windowView)
    expect(reports.windowIdFor('wsA')).toBe(2)
    expect(reports.dropWindow(2).sort()).toEqual(['wsA', 'wsB'])
    expect(reports.viewOf('wsA', true)?.view).toBe(windowView)
    expect(reports.viewOf('wsB', true)?.view).toBe(secondWindowView)
  })

  it('ranks a live client report over a refresh, then the later live one', () => {
    const reports = new WorkspaceViewReports()
    reports.reportFromClient('a', { ws: 'g-a' }, undefined)
    reports.reportFromClient('b', { ws: 'g-b' }, undefined, true)
    expect(reports.viewOf('ws', false)?.view.activeGroupId).toBe('g-a')
    reports.reportFromClient('b', { ws: 'g-b2' }, undefined)
    expect(reports.viewOf('ws', false)?.view.activeGroupId).toBe('g-b2')
    reports.dropClient('b')
    expect(reports.viewOf('ws', false)?.view.activeGroupId).toBe('g-a')
  })

  it('scopes view reports by (connectionId, viewId) and cleans up per view or per connection', () => {
    const reports = new WorkspaceViewReports()
    // First report on a shared connection returns true; subsequent viewIds on the same connection return false.
    expect(reports.reportFromClient('conn-1', { wsA: 'g-main' }, undefined, false, 'main')).toBe(
      true
    )
    expect(
      reports.reportFromClient(
        'conn-1',
        { wsB: 'g-popout', wsA: 'g-popout-a' },
        undefined,
        false,
        'win-2'
      )
    ).toBe(false)

    // Both windows coexist without overwriting each other's workspace views.
    expect(reports.viewOf('wsA', false)?.view.activeGroupId).toBe('g-popout-a')
    expect(reports.viewOf('wsB', false)?.view.activeGroupId).toBe('g-popout')

    // Closing win-2 drops only win-2's reports; main's view for wsA survives and takes over.
    expect(reports.dropClientView('conn-1', 'win-2').sort()).toEqual(['wsA', 'wsB'])
    expect(reports.viewOf('wsA', false)?.view.activeGroupId).toBe('g-main')
    expect(reports.viewOf('wsB', false)).toBeNull()

    // Re-adding a second view then dropping the whole connection clears every viewId on that socket.
    reports.reportFromClient('conn-1', { wsC: 'g-tabwin' }, undefined, false, 'win-3')
    expect(reports.dropClient('conn-1').sort()).toEqual(['wsA', 'wsC'])
    expect(reports.viewOf('wsA', false)).toBeNull()
    expect(reports.viewOf('wsC', false)).toBeNull()
  })

  it('prunes crashed views via liveViewIds, blocks late non-refresh reports after close, and bounds per-connection view count', () => {
    const reports = new WorkspaceViewReports()
    reports.reportFromClient('conn-1', { wsA: 'g-main' }, undefined, false, 'main')
    reports.reportFromClient(
      'conn-1',
      { wsA: 'g-crashed', wsB: 'g-crashed-b' },
      undefined,
      false,
      'win-crashed'
    )
    expect(reports.viewOf('wsA', false)?.view.activeGroupId).toBe('g-crashed')

    // A refresh report carrying liveViewIds prunes crashed windows without closing the shared socket.
    reports.reportFromClient('conn-1', { wsA: 'g-main' }, undefined, true, 'main', ['main'])
    expect(reports.viewOf('wsA', false)?.view.activeGroupId).toBe('g-main')
    expect(reports.viewOf('wsB', false)).toBeNull()

    // Explicit close tombstones the viewId so an in-flight non-refresh report cannot resurrect it.
    reports.reportFromClient('conn-1', { wsA: 'g-win2' }, undefined, false, 'win-2')
    expect(reports.viewOf('wsA', false)?.view.activeGroupId).toBe('g-win2')
    reports.dropClientView('conn-1', 'win-2')
    reports.reportFromClient('conn-1', { wsA: 'g-win2-late' }, undefined, false, 'win-2')
    expect(reports.viewOf('wsA', false)?.view.activeGroupId).toBe('g-main')

    // A genuine refresh (e.g. reopened window with same viewId) clears the tombstone.
    reports.reportFromClient('conn-1', { wsB: 'g-reopened' }, undefined, true, 'win-2')
    expect(reports.viewOf('wsB', false)?.view.activeGroupId).toBe('g-reopened')

    // Closing a singleton key like 'main' and reopening it clears the tombstone when liveViewIds names it,
    // even on a non-refresh report, so reopened windows reusing 'main' are not blocked.
    reports.dropClientView('conn-1', 'main')
    reports.reportFromClient('conn-1', { wsA: 'g-main-late' }, undefined, false, 'main')
    expect(reports.viewOf('wsA', false)).toBeNull()
    reports.reportFromClient('conn-1', { wsA: 'g-main-reopened' }, undefined, false, 'main', [
      'main',
      'win-2'
    ])
    expect(reports.viewOf('wsA', false)?.view.activeGroupId).toBe('g-main-reopened')

    // Per-connection view cap evicts oldest views under churn.
    for (let i = 0; i < 80; i += 1) {
      reports.reportFromClient('conn-churn', { wsA: `g-${i}` }, undefined, false, `win-${i}`)
    }
    expect(reports.clientViewCount('conn-churn')).toBe(64)
  })

  it('keeps the connection bucket when its last view closes so later reports do not re-trigger first-report cleanup', () => {
    const reports = new WorkspaceViewReports()
    expect(reports.reportFromClient('conn-1', { wsA: 'g-1' }, undefined, false, 'main')).toBe(true)

    expect(reports.dropClientView('conn-1', 'main')).toEqual(['wsA'])
    expect(reports.clientViewCount('conn-1')).toBe(0)
    expect(reports.viewOf('wsA', false)).toBeNull()

    // Reopening on the same socket must keep isFirst === false until disconnect drops the connection.
    expect(reports.reportFromClient('conn-1', { wsA: 'g-2' }, undefined, true, 'main')).toBe(false)
    expect(reports.viewOf('wsA', false)?.view.activeGroupId).toBe('g-2')

    // Disconnecting drops the connection bucket so a future connection registers cleanly.
    expect(reports.dropClient('conn-1')).toEqual(['wsA'])
    expect(reports.reportFromClient('conn-1', { wsA: 'g-3' }, undefined, false, 'main')).toBe(true)
  })
})
