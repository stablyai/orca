import { expect, it } from 'vitest'
import { mapCheckConclusion, mapCheckStatus, mapIssueInfo } from './github-read-response'

it('maps gh pr checks error rows to failed and unstarted rows to pending', () => {
  const mapped = ['ERROR', 'EXPECTED', 'WAITING', 'REQUESTED'].map((state) => [
    mapCheckStatus(state),
    mapCheckConclusion(state)
  ])
  expect(mapped).toEqual([
    ['completed', 'failure'],
    ['queued', 'pending'],
    ['queued', 'pending'],
    ['queued', 'pending']
  ])
})

it('preserves valid hex label colors on IssueInfo and omits labelColors when absent', () => {
  expect(
    mapIssueInfo({
      number: 42,
      title: 'Fix crash',
      state: 'open',
      html_url: 'https://github.com/acme/demo/issues/42',
      labels: [
        { name: 'bug', color: 'd73a4a' },
        { name: 'triage', color: null }
      ]
    })
  ).toEqual({
    number: 42,
    title: 'Fix crash',
    state: 'open',
    url: 'https://github.com/acme/demo/issues/42',
    labels: ['bug', 'triage'],
    labelColors: { bug: 'd73a4a' }
  })

  expect(
    mapIssueInfo({
      number: 43,
      title: 'Legacy',
      state: 'closed',
      url: 'https://github.com/acme/demo/issues/43',
      labels: [{ name: 'docs' }]
    })
  ).toEqual({
    number: 43,
    title: 'Legacy',
    state: 'closed',
    url: 'https://github.com/acme/demo/issues/43',
    labels: ['docs']
  })
})
