// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  loadGitLabTaskView,
  resolveGitLabTaskViewState,
  saveGitLabTaskView,
  type GitLabTaskViewState
} from './gitlab-view-storage'

const DEFAULT_VIEW: GitLabTaskViewState = {
  view: 'mrs',
  issueFilter: 'opened',
  mrFilter: 'opened',
  mrInvolvement: null,
  search: ''
}

const SAVED_VIEW: GitLabTaskViewState = {
  view: 'issues',
  issueFilter: 'assigned-to-me',
  mrFilter: 'closed',
  mrInvolvement: 'reviewing',
  search: 'flaky test'
}

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('GitLab task view storage', () => {
  it('round-trips the view, per-tab filters, involvement, and search', () => {
    saveGitLabTaskView(SAVED_VIEW)
    expect(loadGitLabTaskView()).toEqual(SAVED_VIEW)

    saveGitLabTaskView(DEFAULT_VIEW)
    expect(localStorage.length).toBe(0)
    expect(loadGitLabTaskView()).toEqual(DEFAULT_VIEW)
  })

  it('falls back to defaults for corrupted or non-object stored values', () => {
    for (const raw of ['{not-json', '[]', 'null', '"issues"']) {
      vi.stubGlobal('localStorage', { getItem: () => raw })
      expect(loadGitLabTaskView()).toEqual(DEFAULT_VIEW)
    }
  })

  it('ignores unknown enum values and bounds the search', () => {
    expect(
      resolveGitLabTaskViewState({
        view: 'todos',
        issueFilter: 'merged',
        mrFilter: 'assigned-to-me',
        mrInvolvement: 'reviewer',
        search: `  ${'x'.repeat(600)}  `
      })
    ).toEqual({
      view: 'todos',
      issueFilter: 'opened',
      mrFilter: 'opened',
      mrInvolvement: null,
      search: 'x'.repeat(512)
    })
  })

  it('keeps the live view working when storage throws', () => {
    const storageError = new Error('storage blocked')
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw storageError
      },
      setItem: () => {
        throw storageError
      },
      removeItem: () => {
        throw storageError
      }
    })
    expect(loadGitLabTaskView()).toEqual(DEFAULT_VIEW)
    expect(() => saveGitLabTaskView(SAVED_VIEW)).not.toThrow()
    expect(() => saveGitLabTaskView(DEFAULT_VIEW)).not.toThrow()
  })
})
