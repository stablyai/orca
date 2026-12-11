import { describe, expect, it, vi } from 'vitest'
import type { Translate } from '../../i18n/mobile-i18n'
import { commentAuthor } from './mobile-tasks-item-comments'
import {
  createGitHubTask,
  createGitLabTask,
  createGitLabTodoTask,
  englishStatusFallback,
  projectRowStatusLabel,
  taskStatusLabel
} from './mobile-tasks-item-mapping'

vi.mock('react-native', () => ({}))

const taggedTranslate: Translate = (key) => `[${key}]`

const REPO = {
  id: 'repo-1',
  displayName: 'orca',
  path: '/repo/orca',
  provider: 'github' as const
}

describe('phone task item mapping invariants', () => {
  it('keeps canonical English status in list state and translates at render via taskStatusLabel', () => {
    const ghTask = createGitHubTask(REPO, {
      id: '1',
      type: 'pr',
      number: 42,
      title: 'Fix',
      state: 'merged',
      url: 'https://example.com/42',
      labels: [],
      updatedAt: '2026-12-11T10:00:00Z',
      author: 'alice'
    })
    expect(ghTask.status).toBe('Merged')
    expect(taskStatusLabel(ghTask, englishStatusFallback)).toBe('Merged')
    expect(taskStatusLabel(ghTask, taggedTranslate)).toBe('[tasks.options.mergedState]')

    const glTask = createGitLabTask(REPO, {
      id: '2',
      type: 'mr',
      number: 9,
      title: 'MR',
      state: 'locked',
      url: 'https://example.com/9',
      labels: [],
      updatedAt: '2026-12-11T10:00:00Z',
      author: 'bob'
    })
    expect(glTask.status).toBe('Locked')
    expect(taskStatusLabel(glTask, englishStatusFallback)).toBe('Locked')
    expect(taskStatusLabel(glTask, taggedTranslate)).toBe('[tasks.itemMapping.status.locked]')

    const todoTask = createGitLabTodoTask({
      id: 3,
      actionName: 'review_requested',
      targetType: 'MergeRequest',
      targetIid: 12,
      targetTitle: 'Review me',
      targetUrl: 'https://example.com/12',
      projectPath: 'group/proj',
      updatedAt: '2026-12-11T10:00:00Z'
    })
    expect(todoTask.status).toBe('review requested')
    expect(taskStatusLabel(todoTask, englishStatusFallback)).toBe('review requested')
    expect(taskStatusLabel(todoTask, taggedTranslate)).toBe(
      '[tasks.itemMapping.gitlabTodoAction.reviewRequested]'
    )
  })

  it('keeps English status for project row state storage and keeps posted comment mentions unlocalized', () => {
    const row = {
      id: 'p1',
      itemType: 'REDACTED' as const,
      updatedAt: '',
      content: {
        title: '',
        body: null,
        number: null,
        url: null,
        state: null,
        isDraft: false,
        repository: null,
        labels: [],
        assignees: [],
        issueType: null
      }
    }
    expect(projectRowStatusLabel(row, englishStatusFallback)).toBe('Restricted')
    expect(projectRowStatusLabel(row, taggedTranslate)).toBe(
      '[tasks.itemMapping.status.restricted]'
    )

    expect(commentAuthor({ id: 'c1', body: 'hi' })).toBe('unknown')
    expect(commentAuthor({ id: 'c1', body: 'hi' }, taggedTranslate)).toBe(
      '[pullRequest.prCheckDetailContent.unknown]'
    )
  })
})
