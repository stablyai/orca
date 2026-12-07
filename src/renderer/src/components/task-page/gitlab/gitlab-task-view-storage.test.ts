// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { loadGitLabTaskView, saveGitLabTaskView } from './gitlab-task-view-storage'

const KEY = 'orca.gitlab.task-view.v1'

afterEach(() => {
  window.localStorage.clear()
})

describe('GitLab Tasks view storage', () => {
  it('round-trips the saved view and chips', () => {
    saveGitLabTaskView({ view: 'issues', filter: 'assigned-to-me', mrInvolvement: 'reviewing' })
    expect(loadGitLabTaskView()).toEqual({
      view: 'issues',
      filter: 'assigned-to-me',
      mrInvolvement: 'reviewing'
    })
  })

  it('falls back per field for stale, foreign or corrupt saved values', () => {
    // An MR-only state chip saved with the Issues view must not reach the issues query.
    window.localStorage.setItem(KEY, JSON.stringify({ view: 'issues', filter: 'merged' }))
    expect(loadGitLabTaskView()).toEqual({ view: 'issues', filter: 'opened', mrInvolvement: null })

    window.localStorage.setItem(
      KEY,
      JSON.stringify({ view: 'boards', filter: 42, mrInvolvement: 'everyone' })
    )
    expect(loadGitLabTaskView()).toEqual({ view: 'mrs', filter: 'opened', mrInvolvement: null })

    window.localStorage.setItem(KEY, '{not json')
    expect(loadGitLabTaskView()).toEqual({ view: 'mrs', filter: 'opened', mrInvolvement: null })
  })
})
