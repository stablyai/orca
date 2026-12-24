import { describe, expect, it } from 'vitest'
import { answerThread } from './broker-review-thread'

const PULL = { slug: 'example/shop', number: 7 }
const ANSWER = { thread: 'T1', author: 'reviewbot', body: 'Fixed.' }

function github(change: { number?: number; repository?: string; type?: string; login?: string }) {
  const { number = 7, repository = 'example/shop', type = 'Bot', login = 'reviewbot' } = change
  const node = {
    pullRequest: { number, repository: { nameWithOwner: repository } },
    comments: { nodes: [{ author: { login, __typename: type } }] }
  }
  const mutations: string[] = []
  const gh = async (_args: string[], input: string) => {
    const isMutation = JSON.parse(input).query.startsWith('mutation')
    if (isMutation) {
      mutations.push(JSON.parse(input).variables)
    }
    return { code: 0, stdout: JSON.stringify({ data: { node } }), stderr: '' }
  }
  return { gh, mutations }
}

describe('answering a review thread', () => {
  it('answers a thread the bot opened in this pull request', async () => {
    const { gh, mutations } = github({})
    expect(await answerThread(gh, PULL, ANSWER)).toMatchObject({ code: 0 })
    expect(mutations).toEqual([{ thread: 'T1', body: 'Fixed.' }])
  })

  it.each([
    ['of a person', { type: 'User' }],
    ['of another bot', { login: 'other' }],
    ['of another pull request', { number: 8 }],
    ['of another repository', { repository: 'example/other' }]
  ])('refuses a thread %s', async (_label, change) => {
    const { gh, mutations } = github(change)
    await expect(answerThread(gh, PULL, ANSWER)).rejects.toThrow('Quibo only answers threads')
    expect(mutations).toEqual([])
  })
})
