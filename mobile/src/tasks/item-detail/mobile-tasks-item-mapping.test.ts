import { describe, expect, it, vi } from 'vitest'
import zhHant from '../../i18n/locales/zh-Hant.json'
import type { Translate } from '../../i18n/mobile-i18n'

vi.mock('react-native', () => ({}))
import {
  commentAuthor,
  commentSourceLabel,
  taskExternalOpenLabel,
  taskKindLabel,
  taskStatusActionLabel
} from './mobile-tasks-item-comments'
import {
  createGitHubTask,
  createGitLabTask,
  createGitLabTodoTask,
  formatUpdatedAt,
  projectRowStatusLabel,
  taskStatusLabel
} from './mobile-tasks-item-mapping'

function lookup(catalog: Record<string, unknown>, key: string): string | undefined {
  let cursor: unknown = catalog
  for (const part of key.split('.')) {
    if (!cursor || typeof cursor !== 'object') {
      return undefined
    }
    cursor = (cursor as Record<string, unknown>)[part]
  }
  return typeof cursor === 'string' ? cursor : undefined
}

function createCatalogTranslator(catalog: Record<string, unknown>): Translate {
  return (key, fallback, options) => {
    const count = typeof options?.count === 'number' ? options.count : undefined
    const pluralKey = count !== undefined ? `${key}_${count === 1 ? 'one' : 'other'}` : key
    const raw =
      lookup(catalog, pluralKey) ??
      (count === 1 && typeof options?.defaultValue_one === 'string'
        ? options.defaultValue_one
        : fallback)
    return raw.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? ''))
  }
}

const enT = createCatalogTranslator({})
const zhT = createCatalogTranslator(zhHant)

const REPO = {
  id: 'repo-1',
  displayName: 'orca',
  path: '/repo/orca',
  provider: 'github' as const
}

describe('phone task item mapping and comments (P1a-2)', () => {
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
    expect(taskStatusLabel(ghTask, enT)).toBe('Merged')
    expect(taskStatusLabel(ghTask, zhT)).toBe('已合併')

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
    expect(taskStatusLabel(glTask, enT)).toBe('Locked')
    expect(taskStatusLabel(glTask, zhT)).toBe('已鎖定')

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
    expect(taskStatusLabel(todoTask, enT)).toBe('review requested')
    expect(taskStatusLabel(todoTask, zhT)).toBe('要求審查')
  })

  it('formats updated times, project row statuses, task labels, and comments', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
      expect(formatUpdatedAt('2026-12-11T10:00:00Z', enT)).toBe('2h')
      expect(formatUpdatedAt('2026-12-11T10:00:00Z', zhT)).toBe('2 小時')
    } finally {
      vi.useRealTimers()
    }

    expect(
      projectRowStatusLabel(
        {
          id: 'p1',
          itemType: 'REDACTED',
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
        },
        zhT
      )
    ).toBe('受限')

    const ghTask = createGitHubTask(REPO, {
      id: '1',
      type: 'pr',
      number: 42,
      title: 'Fix',
      state: 'open',
      url: 'https://example.com/42',
      labels: [],
      updatedAt: '',
      author: null
    })
    expect(taskKindLabel(ghTask, enT)).toBe('Pull request')
    expect(taskKindLabel(ghTask, zhT)).toBe('PR')
    expect(taskExternalOpenLabel(ghTask, enT)).toBe('Open in GitHub')
    expect(taskExternalOpenLabel(ghTask, zhT)).toBe('在 GitHub 中開啟')
    expect(taskStatusActionLabel(ghTask, enT)).toBe('Close pull request')
    expect(taskStatusActionLabel(ghTask, zhT)).toBe('關閉 PR')

    const todoTask = createGitLabTodoTask({
      id: 4,
      actionName: 'mentioned',
      targetType: 'MergeRequest',
      targetIid: 1,
      targetTitle: 'MR',
      targetUrl: 'https://example.com/1',
      projectPath: 'g/p',
      updatedAt: ''
    })
    expect(taskKindLabel(todoTask, enT)).toBe('Merge request todo')
    expect(taskKindLabel(todoTask, zhT)).toBe('合併請求 待辦')

    expect(commentAuthor({ id: 'c1', body: 'hi' }, enT)).toBe('unknown')
    expect(commentAuthor({ id: 'c1', body: 'hi' }, zhT)).toBe('未知')
    expect(
      commentSourceLabel({ id: 'c1', body: 'hi', path: 'a.ts', line: 5, isResolved: true }, enT)
    ).toBe('Resolved review · a.ts:5')
    expect(
      commentSourceLabel({ id: 'c1', body: 'hi', path: 'a.ts', line: 5, isResolved: true }, zhT)
    ).toBe('已解決的審查 · a.ts:5')
    expect(commentSourceLabel({ id: 'c2', body: 'hi' }, zhT)).toBe('頂層留言')
  })
})
