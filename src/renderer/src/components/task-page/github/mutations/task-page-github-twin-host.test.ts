import { expect, it } from 'vitest'
import {
  materializeTaskPageItemList,
  patchTaskPageGitHubWorkItemPages
} from './task-page-github-work-item-mutation-pages'
import {
  rememberItemSourceScope,
  resolveItemSourceScope
} from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import { taskPageGitHubRepoKey } from '@/store/github/task-records/task-page-github-work-item-mutation-keys'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

const row = (repoHostId: GitHubWorkItem['repoHostId'], title: string): GitHubWorkItem => ({
  id: 'pr:1',
  repoId: 'repo',
  repoHostId,
  type: 'pr',
  number: 1,
  title,
  state: 'open',
  url: 'https://github.com/a/b/pull/1',
  labels: [],
  updatedAt: '2026-12-01T00:00:00Z',
  author: null
})

it('keeps the same repo and item on two hosts apart', () => {
  const local = row(LOCAL_EXECUTION_HOST_ID, 'local row')
  const paired = row(toRuntimeExecutionHostId('box'), 'paired row')

  const listed = materializeTaskPageItemList({
    networkItems: [local, paired],
    previousItems: [],
    queryKey: 'q'
  })
  expect(listed.map((item) => item.title).sort()).toEqual(['local row', 'paired row'])

  const [page] = patchTaskPageGitHubWorkItemPages(
    [[local, paired]],
    { id: local.id, repoId: local.repoId, repoHostId: local.repoHostId },
    { title: 'patched' }
  )
  expect(page?.map((item) => item.title)).toEqual(['patched', 'paired row'])

  rememberItemSourceScope(taskPageGitHubRepoKey(local), 'pr:1', 'scope-local')
  rememberItemSourceScope(taskPageGitHubRepoKey(paired), 'pr:1', 'scope-paired')
  expect(resolveItemSourceScope(taskPageGitHubRepoKey(local), 'pr:1')).toBe('scope-local')
})
