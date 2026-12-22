import { expect, it } from 'vitest'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { createGitLabTodoTask, createLinearTask } from '../item-detail/mobile-tasks-item-mapping'
import { forYouSections, itemEntries, mergeWithGitHub } from './task-entries'
import { steadyEntries } from './use-steady-entries'

const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString()

const github = (n: number): TaskItem => ({
  key: `github-${n}`,
  provider: 'github',
  title: '',
  subtitle: '',
  status: '',
  updatedAt: day(31),
  source: {
    id: `${n}`,
    type: 'issue',
    number: n,
    title: '',
    state: 'open',
    url: '',
    labels: [],
    createdAt: day(n),
    updatedAt: day(31),
    author: null,
    repoId: 'web',
    repoName: 'web'
  }
})

const linear = (n: number): TaskItem =>
  createLinearTask({
    id: `linear-${n}`,
    identifier: `ENG-${n}`,
    title: '',
    url: '',
    state: { name: '', type: 'unstarted', color: '' },
    team: { id: 't', name: '', key: 'ENG' },
    labels: [],
    priority: 0,
    createdAt: day(n),
    updatedAt: day(31)
  })

const days = (items: TaskItem[]) =>
  items.map((item) => (item.provider === 'linear' ? item.source.identifier : item.key))

it("holds other sources' older rows until GitHub's pages reach them", () => {
  const others = [linear(3), linear(19), linear(11)]
  const first = [20, 18].map(github)
  const second = [...first, ...[12, 10].map(github)]

  const onFirst = days(mergeWithGitHub(first, others, true))
  const onSecond = days(mergeWithGitHub(second, others, true))

  expect(onFirst).toEqual(['github-20', 'ENG-19', 'github-18'])
  expect(onSecond).toEqual([...onFirst, 'github-12', 'ENG-11', 'github-10'])
  expect(days(mergeWithGitHub(second, others, false))).toEqual([...onSecond, 'ENG-3'])
})

it('puts a merge request with several to-dos where it asks most of you', () => {
  const todo = (id: number, actionName: string, target: number, n: number) =>
    createGitLabTodoTask({
      id,
      actionName,
      targetType: 'MergeRequest',
      targetIid: target,
      targetTitle: `!${target}`,
      targetUrl: `https://gitlab.com/acme/web/-/merge_requests/${target}`,
      projectPath: 'acme/web',
      updatedAt: day(n)
    })
  const items = [
    todo(1, 'mentioned', 7, 9),
    todo(2, 'review_requested', 7, 3),
    todo(3, 'ok_to_merge', 8, 8),
    todo(5, 'ok_to_merge', 9, 7),
    todo(4, 'build_failed', 9, 2)
  ]
  const rows = forYouSections([{ provider: 'gitlab', query: '', params: {}, items }], '')

  expect(rows.review.map(({ title }) => title)).toEqual(['!7'])
  expect(rows.mine.map(({ title }) => title)).toEqual(['!9', '!8'])
  expect(rows.assigned).toEqual([])
})

it('keeps late rows out from above what is being read, and still loads below', () => {
  const shown = itemEntries([20, 18, 16].map(github))
  // A slow source's rows, a closed task, and the next page, all at once.
  const next = itemEntries([linear(19), github(20), linear(17), github(16), github(14), linear(13)])
  const steady = steadyEntries(shown, next)
  expect(steady.map(({ key }) => key)).toEqual([
    'github-20',
    'github-16',
    'github-14',
    'linear:workspace:linear-13'
  ])
})
