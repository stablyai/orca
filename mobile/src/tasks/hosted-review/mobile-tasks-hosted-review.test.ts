import { describe, expect, it } from 'vitest'
import zhHant from '../../i18n/locales/zh-Hant.json'
import type { Translate } from '../../i18n/mobile-i18n'
import {
  GITHUB_CONNECTION_CHANGED,
  GITHUB_DESKTOP_UPDATE_REQUIRED,
  GITHUB_TARGET_CHECK_TIMED_OUT,
  localizeGitHubTargetError
} from '../../source-control/review/github-operations/github-target-invocation'
import { assemblePrSidebarState } from '../../source-control/review/pull-request/pr-sidebar-slice-operations'
import type { PendingHostedStateChange } from '../mobile-tasks-project-workspace-types'
import { jiraFilterLabel } from '../providers/jira/mobile-jira-issue-filters'
import {
  buildPartialRepositoryNotice,
  repositoryCount,
  setupSourceLabel
} from '../repositories/mobile-tasks-repository-presentation'
import {
  formatGitHubPRDelta,
  formatGitHubReviewState,
  getGitHubReviewSummary,
  getHostedStateConfirmLabel,
  getHostedStateConfirmMessage,
  getHostedStateConfirmTitle,
  getLinearPriorityLabel,
  hostedBranchSummary
} from './mobile-tasks-hosted-review'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function lookup(catalog: Record<string, unknown>, key: string): string | undefined {
  let cursor: unknown = catalog
  for (const part of key.split('.')) {
    if (!isRecord(cursor)) {
      return undefined
    }
    cursor = cursor[part]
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

describe('phone task formatters (P1a-1)', () => {
  it('formats hosted review labels in English and zh-Hant', () => {
    expect(getLinearPriorityLabel(enT, 1)).toBe('Urgent')
    expect(getLinearPriorityLabel(zhT, 1)).toBe('緊急')
    expect(getLinearPriorityLabel(zhT, 9)).toBe('P9')

    expect(formatGitHubReviewState('CHANGES_REQUESTED', enT)).toBe('Changes requested')
    expect(formatGitHubReviewState('CHANGES_REQUESTED', zhT)).toBe('要求變更')
    expect(getGitHubReviewSummary({}, enT)).toBe('No reviewers')
    expect(getGitHubReviewSummary({}, zhT)).toBe('無審查者')
    expect(
      getGitHubReviewSummary(
        { reviewRequests: [{ login: 'octocat', name: null, avatarUrl: null }] },
        zhT
      )
    ).toBe('octocat - 已要求審查')

    expect(
      formatGitHubPRDelta(
        {
          id: '1',
          type: 'pr',
          number: 7,
          title: 'PR',
          state: 'open',
          url: 'https://example.com/7',
          labels: [],
          updatedAt: '',
          author: null,
          repoId: 'r1',
          repoName: 'orca',
          additions: 10,
          deletions: 2,
          changedFiles: 1
        },
        enT
      )
    ).toBe('+10 -2 1 file')

    const githubPr = {
      key: 'gh:1',
      provider: 'github' as const,
      title: 'PR',
      subtitle: 'orca #7',
      status: 'Open',
      updatedAt: '',
      source: {
        id: '1',
        type: 'pr' as const,
        number: 7,
        title: 'PR',
        state: 'open' as const,
        url: 'https://example.com/7',
        labels: [],
        updatedAt: '',
        author: null,
        repoId: 'r1',
        repoName: 'orca'
      }
    }
    expect(hostedBranchSummary(githubPr, enT)).toEqual({ head: 'unknown head', base: 'base' })
    expect(hostedBranchSummary(githubPr, zhT)).toEqual({ head: '未知來源分支', base: '基底分支' })

    const closePr: PendingHostedStateChange = {
      source: 'task',
      item: githubPr,
      nextState: 'closed'
    }
    expect(getHostedStateConfirmTitle(closePr, enT)).toBe('Close Pull Request')
    expect(getHostedStateConfirmMessage(closePr, enT)).toBe('Close PR #7?')
    expect(getHostedStateConfirmLabel(closePr, enT)).toBe('Close PR')
    expect(getHostedStateConfirmTitle(closePr, zhT)).toBe('關閉 PR')
    expect(getHostedStateConfirmMessage(closePr, zhT)).toBe('要關閉 PR #7 嗎？')
  })

  it('formats Jira filters and repository presentation copy', () => {
    expect(jiraFilterLabel(enT, 'reported')).toBe('Reported')
    expect(jiraFilterLabel(zhT, 'reported')).toBe('已報告')

    expect(repositoryCount(1, enT)).toBe('1 repository')
    expect(repositoryCount(3, enT)).toBe('3 repositories')
    expect(repositoryCount(3, zhT)).toBe('3 個存放庫')

    expect(buildPartialRepositoryNotice(1, 1, enT)).toBe('1 of 1 repository failed to load.')
    expect(buildPartialRepositoryNotice(2, 5, enT)).toBe('2 of 5 repositories failed to load.')
    expect(buildPartialRepositoryNotice(2, 5, zhT)).toBe('共 5 個存放庫，其中 2 個載入失敗。')

    expect(setupSourceLabel('orca.yaml', zhT)).toBe('orca.yaml')
    expect(setupSourceLabel('legacy', enT)).toBe('local hooks')
    expect(setupSourceLabel('legacy', zhT)).toBe('本機鉤子')
    expect(setupSourceLabel('repo', zhT)).toBe('存放庫鉤子')
  })

  it('localizes GitHub target errors directly and in PR sidebar state', () => {
    expect(localizeGitHubTargetError(GITHUB_CONNECTION_CHANGED, enT)).toBe(
      GITHUB_CONNECTION_CHANGED
    )
    expect(localizeGitHubTargetError(GITHUB_TARGET_CHECK_TIMED_OUT, zhT)).toBe(
      '確認執行中的 Orca 伺服器時逾時。'
    )
    expect(localizeGitHubTargetError(GITHUB_DESKTOP_UPDATE_REQUIRED, zhT)).toBe(
      '請更新電腦版 Orca，才能編輯此項目或載入其存放庫選項。'
    )
    expect(localizeGitHubTargetError('Other error', zhT)).toBeNull()

    const failed = assemblePrSidebarState({
      shown: true,
      review: undefined,
      reviewFailed: true,
      reviewError: new Error(GITHUB_CONNECTION_CHANGED),
      checks: undefined,
      checksFailed: false,
      checksError: null,
      details: undefined,
      detailsFailed: false,
      detailsDemanded: false,
      isGitLabRepo: false,
      gitlabData: undefined,
      gitlabProject: null,
      reviewProvider: 'github',
      t: zhT
    })
    expect(failed).toEqual({
      kind: 'error',
      message: 'Orca 伺服器連線已變更。請重試。'
    })
  })
})
