import { describe, expect, it, vi } from 'vitest'
import { WorkspaceViewReports } from './workspace-view-reports'

vi.mock('../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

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
})
