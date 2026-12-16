import { describe, expect, it } from 'vitest'
import type { DetectedWorktree, Worktree } from '../../../../shared/worktree/types'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import {
  attachmentPickerDefaultPath,
  attachmentPickerDefaultPathForTab
} from './attachment-picker-default-path'

const REPO = TEST_REPO.id
const LOCAL = `${REPO}::/w/local`
const REMOTE = `${REPO}::/w/remote`

function detected(id: string, hostId: Worktree['hostId']): DetectedWorktree {
  return {
    id,
    repoId: REPO,
    path: id.slice(REPO.length + 2),
    head: 'abc',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId,
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible: true
  }
}

function stateWith(worktrees: DetectedWorktree[]) {
  const store = createTestStore()
  seedStore(store, {
    repos: [{ ...TEST_REPO, executionHostId: 'local' }],
    detectedWorktreesByRepo: {
      [REPO]: { repoId: REPO, authoritative: true, source: 'git', worktrees }
    }
  })
  return store.getState()
}

describe('attachmentPickerDefaultPath', () => {
  it('answers a local worktree folder so the picker opens there', () => {
    expect(attachmentPickerDefaultPath(stateWith([detected(LOCAL, 'local')]), LOCAL)).toBe('/w/local')
  })

  it('reads a remote or unknown workspace as no preference', () => {
    const state = stateWith([detected(REMOTE, 'runtime:remote-1')])
    expect(attachmentPickerDefaultPath(state, REMOTE)).toBeUndefined()
    expect(attachmentPickerDefaultPath(state, null)).toBeUndefined()
    expect(attachmentPickerDefaultPath(state, `${REPO}::/w/gone`)).toBeUndefined()
  })
})

describe('attachmentPickerDefaultPathForTab', () => {
  it('follows a terminal tab to its worktree', () => {
    const store = createTestStore()
    seedStore(store, {
      repos: [{ ...TEST_REPO, executionHostId: 'local' }],
      detectedWorktreesByRepo: {
        [REPO]: { repoId: REPO, authoritative: true, source: 'git', worktrees: [detected(LOCAL, 'local')] }
      },
      tabsByWorktree: {
        [LOCAL]: [makeTab({ id: 'tab-1', worktreeId: LOCAL })]
      }
    })
    expect(attachmentPickerDefaultPathForTab(store.getState(), 'tab-1')).toBe('/w/local')
    expect(attachmentPickerDefaultPathForTab(store.getState(), null)).toBeUndefined()
    expect(attachmentPickerDefaultPathForTab(store.getState(), 'tab-missing')).toBeUndefined()
  })
})
