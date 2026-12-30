import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { createLinearClient } from '../requests/linear-sdk'
import { updateIssue } from './linear-issue-mutations'

vi.mock('../accounts/linear-account-client', () => ({
  isAuthError: () => false,
  getClients: async () => [
    {
      workspace: { id: 'workspace-1' },
      client: createLinearClient({ apiUrl: 'http://127.0.0.1:9/graphql', apiKey: 'lin_api_key' })
    }
  ]
}))

afterEach(() => setMainHttpClient(null))

it('sends only the changed label, which Linear applies without replacing the others', async () => {
  const sent: unknown[] = []
  setMainHttpClient({
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)).variables.input)
      return Response.json({ data: { issueUpdate: { success: true } } })
    },
    proxySession: () => null
  })

  await updateIssue('issue-1', { labelIds: ['bug', 'ui'], addedLabelIds: ['ui'] })
  await updateIssue('issue-1', { labelIds: ['ui'], removedLabelIds: ['bug'] })
  await updateIssue('issue-1', { labelIds: ['ui'], addedLabelIds: [] })

  expect(sent).toEqual([
    { addedLabelIds: ['ui'] },
    { removedLabelIds: ['bug'] },
    { labelIds: ['ui'] }
  ])
})

function serveDescription(stored: string): () => string {
  setMainHttpClient({
    fetch: async (_url, init) => {
      const { query, variables } = JSON.parse(String(init?.body))
      if (query.startsWith('mutation')) {
        stored = variables.input.description
        return Response.json({ data: { issueUpdate: { success: true } } })
      }
      return Response.json({ data: { issue: { id: 'issue-1', description: stored } } })
    },
    proxySession: () => null
  })
  return () => stored
}

it('keeps what others wrote in a description since the edit started', async () => {
  const onLinear = serveDescription('* cart (ana: done)\n* total\n\nCause (ana): rounding.')

  await updateIssue('issue-1', {
    baseDescription: '* cart\n* total',
    description: '* cart\n* total twice'
  })

  expect(onLinear()).toBe('* cart (ana: done)\n* total twice\n\nCause (ana): rounding.')
})

it('keeps both of two description saves that overlap', async () => {
  const onLinear = serveDescription('cart\n\ntotal')

  await Promise.all([
    updateIssue('issue-1', { baseDescription: 'cart\n\ntotal', description: 'cart one\n\ntotal' }),
    updateIssue('issue-1', { baseDescription: 'cart\n\ntotal', description: 'cart\n\ntotal two' })
  ])

  expect(onLinear()).toBe('cart one\n\ntotal two')
})

it.each([
  ['landed', 'Steps\n\nfoo\n\nana', 'Steps\n\nfoo bar\n\nana'],
  ['may have landed and been reworded', 'Steps\n\nfood\n\nana', 'Steps\n\nfood\n\nana\n\nfoo bar']
])('keeps what others wrote when a save reported as failed %s', async (_case, stored, saved) => {
  const onLinear = serveDescription(stored)
  await updateIssue('issue-1', {
    baseDescription: 'Steps',
    unconfirmedDescriptions: ['Steps\n\nfoo'],
    description: 'Steps\n\nfoo bar'
  })
  expect(onLinear()).toBe(saved)
})
