import { describe, expect, it } from 'vitest'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { AppState } from '@/store/types'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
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

  it("leaves a viewed person's tabs out, so theirs never shadow or join this window's", () => {
    const own = makeTab({ id: 'tab-1', worktreeId: 'wt-1' })
    const viewedKey = personWorkspaceKey({
      folderWorkspaceId: 'home',
      botId: 'bot-1',
      accountId: 'acct-1'
    })
    const theirs = makeTab({ id: 'tab-1', worktreeId: viewedKey })
    const theirOnly = makeTab({ id: 'tab-theirs', worktreeId: viewedKey })

    const index = indexUniqueTerminalTabsById({ 'wt-1': [own], [viewedKey]: [theirs, theirOnly] })
    expect(index.get('tab-1')).toEqual({ worktreeId: 'wt-1', tab: own })
    expect(index.has('tab-theirs')).toBe(false)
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
        ptyIdsByLeafId: { 'leaf-1': 'pty-1', 'leaf-2': 'pty-2', 'leaf-empty': '' }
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
})
