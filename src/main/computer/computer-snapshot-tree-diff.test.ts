import { describe, expect, it } from 'vitest'
import type { ComputerSnapshotResult } from '#shared/computer/computer-use-runtime-types'
import { ComputerTreeBaselines } from './computer-snapshot-tree-diff'

function makeSnapshotResult(overrides: {
  id: string
  treeText: string
  rootElementIndex?: number
}): ComputerSnapshotResult {
  return {
    snapshot: {
      id: overrides.id,
      app: { name: 'Notes', bundleId: 'com.apple.Notes', pid: 4242 },
      window: { id: 101, index: 0, title: 'Notes', width: 1200, height: 800 },
      coordinateSpace: 'window',
      treeText: overrides.treeText,
      elementCount: 25,
      focusedElementId: null,
      ...(overrides.rootElementIndex === undefined
        ? {}
        : { rootElementIndex: overrides.rootElementIndex })
    },
    screenshot: null,
    screenshotStatus: { state: 'skipped', reason: 'no_screenshot_flag' }
  }
}

const FULL_TREE_BEFORE = [
  'App=com.apple.Notes (pid 4242)',
  'Window: "Notes", App: Notes.',
  '',
  '0 window "Notes"',
  '\t1 toolbar "Main Toolbar"',
  '\t\t2 button "New Note"',
  '\t\t3 button "Delete Note"',
  '\t\t4 button "Share Note"',
  '\t\t5 button "Format Text"',
  '\t\t6 button "Checklist"',
  '\t\t7 button "Insert Table"',
  '\t\t8 button "Lock Note"',
  '\t\t9 textField "Search Notes"',
  '\t10 group "Sidebar"',
  '\t\t11 list "Folders"',
  '\t\t\t12 row "All iCloud"',
  '\t\t\t13 row "Work Projects"',
  '\t\t\t14 row "Personal Notes"',
  '\t\t\t15 row "Archive"',
  '\t\t\t16 row "Recently Deleted"',
  '\t17 group "Note List"',
  '\t\t18 list "Notes"',
  '\t\t\t19 row "Quarterly Roadmap"',
  '\t\t\t20 row "Meeting Notes"',
  '\t\t\t21 row "Release Checklist"',
  '\t22 group "Editor"',
  '\t\t23 textArea "Body", Value: "draft"',
  '\t\t24 checkbox "Pin", Value: 0'
].join('\n')

const FULL_TREE_AFTER_CLICK = FULL_TREE_BEFORE.replace(
  '\t\t24 checkbox "Pin", Value: 0',
  '\t\t24 checkbox "Pin", Value: 1'
)

const SUBTREE_ROOT_22 = [
  'App=com.apple.Notes (pid 4242)',
  'Window: "Notes", App: Notes.',
  'Showing element 22 and its descendants.',
  '',
  '22 group "Editor"',
  '\t23 textArea "Body", Value: "draft"',
  '\t24 checkbox "Pin", Value: 0'
].join('\n')

const SUBTREE_ROOT_0 = [
  'App=com.apple.Notes (pid 4242)',
  'Window: "Notes", App: Notes.',
  'Showing element 0 and its descendants.',
  '',
  '0 window "Notes"',
  '\t1 toolbar "Main Toolbar"',
  '\t\t2 button "New Note"',
  '\t\t3 button "Delete Note"',
  '\t\t4 button "Share Note"',
  '\t\t5 button "Format Text"',
  '\t\t6 button "Checklist"',
  '\t\t7 button "Insert Table"',
  '\t\t8 button "Lock Note"',
  '\t\t9 textField "Search Notes"',
  '\t10 group "Sidebar"',
  '\t\t11 list "Folders"',
  '\t\t\t12 row "All iCloud"',
  '\t\t\t13 row "Work Projects"',
  '\t\t\t14 row "Personal Notes"',
  '\t\t\t15 row "Archive"',
  '\t\t\t16 row "Recently Deleted"'
].join('\n')

describe('ComputerTreeBaselines', () => {
  it('preserves the full-window baseline across subtree snapshots', () => {
    const baselines = new ComputerTreeBaselines()

    const initial = baselines.apply(
      { app: 'Notes' },
      makeSnapshotResult({ id: 'snap-1', treeText: FULL_TREE_BEFORE })
    )
    expect(initial.snapshot.treeDiff).toBeUndefined()

    const subtree = baselines.apply(
      { app: 'Notes', rootElementIndex: 22 },
      makeSnapshotResult({ id: 'snap-2', treeText: SUBTREE_ROOT_22, rootElementIndex: 22 })
    )
    expect(subtree.snapshot.treeDiff).toBeUndefined()
    expect(subtree.snapshot.treeText).toBe(SUBTREE_ROOT_22)

    const afterClick = baselines.apply(
      { app: 'Notes', treeDiff: true },
      makeSnapshotResult({ id: 'snap-3', treeText: FULL_TREE_AFTER_CLICK })
    )
    expect(afterClick.snapshot.treeDiff).toEqual({
      baseSnapshotId: 'snap-1',
      changed: 1,
      added: 0,
      removed: 0
    })
    expect(afterClick.snapshot.treeText).toContain('~ \t\t24 checkbox "Pin", Value: 1')
  })

  it('does not diff a subtree snapshot against the full-window baseline', () => {
    const baselines = new ComputerTreeBaselines()

    baselines.apply(
      { app: 'Notes' },
      makeSnapshotResult({ id: 'snap-1', treeText: FULL_TREE_BEFORE })
    )

    const subtree = baselines.apply(
      { app: 'Notes', rootElementIndex: 0, treeDiff: true },
      makeSnapshotResult({ id: 'snap-2', treeText: SUBTREE_ROOT_0, rootElementIndex: 0 })
    )
    expect(subtree.snapshot.treeDiff).toBeUndefined()
    expect(subtree.snapshot.treeText).toBe(SUBTREE_ROOT_0)
  })

  it('still returns a diff between consecutive full-window snapshots', () => {
    const baselines = new ComputerTreeBaselines()

    baselines.apply(
      { app: 'Notes' },
      makeSnapshotResult({ id: 'snap-1', treeText: FULL_TREE_BEFORE })
    )

    const afterClick = baselines.apply(
      { app: 'Notes', treeDiff: true },
      makeSnapshotResult({ id: 'snap-2', treeText: FULL_TREE_AFTER_CLICK })
    )
    expect(afterClick.snapshot.treeDiff).toEqual({
      baseSnapshotId: 'snap-1',
      changed: 1,
      added: 0,
      removed: 0
    })
  })
})
