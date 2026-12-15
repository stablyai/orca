import { describe, expect, it } from 'vitest'
import { createTaskPageJiraLoadFailureState } from './task-page-jira-load-state'

describe('createTaskPageJiraLoadFailureState', () => {
  it('shows the main-process reason without the Electron IPC wrapper', () => {
    const state = createTaskPageJiraLoadFailureState(
      new Error("Error invoking remote method 'jira:listIssues': Error: fetch failed")
    )

    expect(state.error.details).toBe('fetch failed')
  })
})
