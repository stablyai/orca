import { describe, expect, it } from 'vitest'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { AppState } from '@/store/types'
import {
  collectLiveUnmountedTerminalTabs,
  indexTerminalTabIdsByPtyId,
  indexUniqueTerminalTabsById
} from './parked-terminal-tab-candidates'

describe('parked-terminal-tab-candidates', () => {
  it('indexes unique terminal tabs by id and excludes ambiguous duplicates', () => {
    const tab1 = makeTab({ id: 'tab-1', worktreeId: 'wt-1' })
    const tab2 = makeTab({ id: 'tab-2', worktreeId: 'wt-2' })
    const dupA = makeTab({ id: 'tab-dup', worktreeId: 'wt-1' })
    const dupB = makeTab({ id: 'tab-dup', worktreeId: 'wt-2' })

    const tabsByWorktree: AppState['tabsByWorktree'] = {
      'wt-1': [tab1, dupA],
      'wt-2': [tab2, dupB]
    }

    const index = indexUniqueTerminalTabsById(tabsByWorktree)
    expect(index.get('tab-1')).toEqual({ worktreeId: 'wt-1', tab: tab1 })
    expect(index.get('tab-2')).toEqual({ worktreeId: 'wt-2', tab: tab2 })
    expect(index.has('tab-dup')).toBe(false)
    // WeakMap cache returns the same index for the same source identity.
    expect(indexUniqueTerminalTabsById(tabsByWorktree)).toBe(index)
  })

  it('indexes terminal tab ids by saved ptyId and collects only matching non-ambiguous tabs', () => {
    const tab1 = makeTab({ id: 'tab-1', worktreeId: 'wt-1' })
    const tab2 = makeTab({ id: 'tab-2', worktreeId: 'wt-2' })
    const tabIdle = makeTab({ id: 'tab-idle', worktreeId: 'wt-3' })
    const tabsByWorktree: AppState['tabsByWorktree'] = {
      'wt-1': [tab1],
      'wt-2': [tab2],
      'wt-3': [tabIdle]
    }
    const terminalLayoutsByTabId: AppState['terminalLayoutsByTabId'] = {
      'tab-1': {
        root: null,
        activeLeafId: 'leaf-1',
        expandedLeafId: null,
        ptyIdsByLeafId: {
          'leaf-1': 'pty-1',
          'leaf-2': 'pty-2',
          'leaf-empty': ''
        }
      },
      'tab-2': {
        root: null,
        activeLeafId: 'leaf-3',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-3': 'pty-2', 'leaf-4': 'pty-2' }
      },
      'tab-idle': {
        root: null,
        activeLeafId: 'leaf-5',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-5': 'pty-idle' }
      }
    }

    const index = indexTerminalTabIdsByPtyId(terminalLayoutsByTabId)
    expect(index.get('pty-1')).toEqual(['tab-1'])
    expect(index.get('pty-2')).toEqual(['tab-1', 'tab-2'])
    expect(index.has('')).toBe(false)
    expect(indexTerminalTabIdsByPtyId(terminalLayoutsByTabId)).toBe(index)

    const matches = collectLiveUnmountedTerminalTabs(
      { tabsByWorktree, terminalLayoutsByTabId },
      new Set(['pty-1']),
      ['pty-2'],
      new Set(['tab-2'])
    )
    expect(matches).toEqual([{ worktreeId: 'wt-1', tab: tab1 }])
  })

  it('reuses the pty index across focus/ratio-only layout replacements and rebuilds on pty changes', () => {
    const layout = (activeLeafId: string, ptyIdsByLeafId: Record<string, string>) => ({
      root: null,
      activeLeafId,
      expandedLeafId: null,
      ptyIdsByLeafId
    })
    const tab1Ptys = { 'leaf-1': 'pty-1', 'leaf-2': 'pty-2' }
    const base: AppState['terminalLayoutsByTabId'] = {
      'tab-1': layout('leaf-1', tab1Ptys),
      'tab-2': layout('leaf-3', { 'leaf-3': 'pty-3' })
    }
    const index = indexTerminalTabIdsByPtyId(base)

    // Focus change: new record + new tab snapshot, same ptyIdsByLeafId object.
    const focused = { ...base, 'tab-1': layout('leaf-2', tab1Ptys) }
    expect(indexTerminalTabIdsByPtyId(focused)).toBe(index)

    // Persisted snapshot: structurally identical ptyIdsByLeafId copy.
    const resnapshotted = {
      ...focused,
      'tab-2': layout('leaf-3', { 'leaf-3': 'pty-3' })
    }
    expect(indexTerminalTabIdsByPtyId(resnapshotted)).toBe(index)

    // Re-persisted snapshot with reordered leaves keeps the same PTY membership.
    const reordered = {
      ...resnapshotted,
      'tab-1': layout('leaf-2', { 'leaf-2': 'pty-2', 'leaf-1': 'pty-1' })
    }
    expect(indexTerminalTabIdsByPtyId(reordered)).toBe(index)

    // PTY membership change rebuilds.
    const rebound = {
      ...resnapshotted,
      'tab-2': layout('leaf-3', { 'leaf-3': 'pty-4' })
    }
    const reboundIndex = indexTerminalTabIdsByPtyId(rebound)
    expect(reboundIndex).not.toBe(index)
    expect(reboundIndex.get('pty-4')).toEqual(['tab-2'])
    expect(reboundIndex.has('pty-3')).toBe(false)

    // Tab removal rebuilds.
    const removed: AppState['terminalLayoutsByTabId'] = {
      'tab-1': rebound['tab-1']
    }
    const removedIndex = indexTerminalTabIdsByPtyId(removed)
    expect(removedIndex).not.toBe(reboundIndex)
    expect(removedIndex.has('pty-4')).toBe(false)
    expect(removedIndex.get('pty-1')).toEqual(['tab-1'])

    // Tab added rebuilds.
    const added = {
      ...removed,
      'tab-3': layout('leaf-9', { 'leaf-9': 'pty-9' })
    }
    expect(indexTerminalTabIdsByPtyId(added).get('pty-9')).toEqual(['tab-3'])
  })
})
