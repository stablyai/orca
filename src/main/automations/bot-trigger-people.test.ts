import { expect, it, vi } from 'vitest'
import { withTriggerPeople } from './bot-trigger-people'

const slackRule = {
  id: 'rule',
  source: 'slack',
  event: 'mentioned',
  from: ['@U01234567']
} satisfies {
  id: string
  source: 'slack'
  event: 'mentioned'
  from: string[]
}

it('accepts prefixed Slack and Linear ids without treating them as names', async () => {
  const search = vi.fn(async () => [])

  const resolved = await withTriggerPeople(search, [
    slackRule,
    { ...slackRule, id: 'trimmed', from: [' U01234567 '] }
  ])
  const [slack, trimmed] = resolved ?? []
  const linearResolved = await withTriggerPeople(search, [
    {
      ...slackRule,
      source: 'linear',
      from: ['@01234567-89ab-cdef-0123-456789abcdef']
    }
  ])
  const [linear] = linearResolved ?? []

  expect(slack).toMatchObject({ from: ['U01234567'] })
  expect(trimmed).toMatchObject({ from: ['U01234567'] })
  expect(linear).toMatchObject({ from: ['01234567-89ab-cdef-0123-456789abcdef'] })
  expect(search).not.toHaveBeenCalled()
})

it('keeps prefixed names and GitHub ids on name lookup', async () => {
  const search = vi.fn(async (source: string, query: string) => {
    if (source === 'slack' && query === 'BERNADETTE') {
      return [{ id: 'U09876543', name: 'BERNADETTE' }]
    }
    return [{ id: '12345', name: '12345' }]
  })

  const slackResolved = await withTriggerPeople(search, [{ ...slackRule, from: ['@BERNADETTE'] }])
  const [slack] = slackResolved ?? []
  const githubResolved = await withTriggerPeople(search, [
    {
      id: 'github-rule',
      source: 'github',
      event: 'comment',
      from: ['@12345']
    }
  ])
  const [github] = githubResolved ?? []

  expect(slack).toMatchObject({ from: ['U09876543'] })
  expect(github).toMatchObject({ from: ['12345'] })
  expect(search).toHaveBeenNthCalledWith(1, 'slack', 'BERNADETTE')
  expect(search).toHaveBeenNthCalledWith(2, 'github', '12345')
})
