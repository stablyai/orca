import { describe, expect, it, vi } from 'vitest'
import type { Translate } from '../../../i18n/mobile-i18n'
import { englishStatusFallback, taskStatusLabel } from '../../item-detail/mobile-tasks-item-mapping'
import { createGiteaTask } from './mobile-gitea-task-source'

vi.mock('react-native', () => ({}))

const taggedTranslate: Translate = (key) => `[${key}]`

const REPO = {
  id: 'repo-1',
  displayName: 'orca',
  path: '/repo/orca',
  provider: 'gitea' as const
}

function giteaRow(type: 'issue' | 'pull', state: 'open' | 'closed' | 'merged', draft = false) {
  return {
    id: 7,
    type,
    number: 7,
    title: 'Fix',
    state,
    url: 'https://gitea.example/o/r/pulls/7',
    updatedAt: '2026-12-13T10:00:00Z',
    draft
  }
}

describe('Gitea phone task status', () => {
  it('keeps English status in list state and translates at render', () => {
    const merged = createGiteaTask(REPO, giteaRow('pull', 'merged'))
    expect(merged.status).toBe('Merged')
    expect(taskStatusLabel(merged, englishStatusFallback)).toBe('Merged')
    expect(taskStatusLabel(merged, taggedTranslate)).toBe('[tasks.options.mergedState]')

    const draft = createGiteaTask(REPO, giteaRow('pull', 'open', true))
    expect(draft.status).toBe('Draft')
    expect(taskStatusLabel(draft, taggedTranslate)).toBe('[tasks.row.draft]')

    const closedIssue = createGiteaTask(REPO, giteaRow('issue', 'closed'))
    expect(closedIssue.status).toBe('Closed')
    expect(taskStatusLabel(closedIssue, taggedTranslate)).toBe('[tasks.options.closedState]')
  })
})
