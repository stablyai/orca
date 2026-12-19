import { describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import { LINEAR_AGENT_ACCESS_METHODS } from './linear-agent-access'
import { LINEAR_METHODS } from './linear'

function createHarness() {
  const linearIssueCreate = vi.fn(async (_params: { body?: string }) => ({
    issue: { id: 'issue-1' }
  }))
  const linearCreateIssue = vi.fn(
    async (_teamId: string, _title: string, _description?: string) => ({ ok: true })
  )
  const runtime = { getRuntimeId: () => 'runtime-test', linearIssueCreate, linearCreateIssue }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers call only the stubbed methods.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: [...LINEAR_METHODS, ...LINEAR_AGENT_ACCESS_METHODS]
  })
  const call = (method: string, params: unknown) =>
    dispatcher.dispatch({ id: '1', authToken: 'test', method, params }, {})
  return { call, linearIssueCreate, linearCreateIssue }
}

describe('Linear create RPC empty descriptions', () => {
  it('agent linear.issueCreate preserves explicit empty body and leaves omitted body undefined', async () => {
    const { call, linearIssueCreate } = createHarness()

    await expect(call('linear.issueCreate', { title: 'Title', body: '' })).resolves.toMatchObject({
      ok: true
    })
    expect(linearIssueCreate.mock.calls[0]?.[0]).toMatchObject({ body: '' })

    await call('linear.issueCreate', { title: 'Title' })
    expect(linearIssueCreate.mock.calls[1]?.[0]?.body).toBeUndefined()

    await call('linear.issueCreate', { title: 'Title', body: '   ' })
    expect(linearIssueCreate.mock.calls[2]?.[0]?.body).toBeUndefined()
  })

  it('desktop linear.createIssue preserves explicit empty description, trims text, and omits blank descriptions', async () => {
    const { call, linearCreateIssue } = createHarness()
    const base = { teamId: 'team-1', title: 'Title' }

    await expect(call('linear.createIssue', { ...base, description: '' })).resolves.toMatchObject({
      ok: true
    })
    expect(linearCreateIssue.mock.calls[0]?.[2]).toBe('')

    await call('linear.createIssue', { ...base, description: '  body  ' })
    expect(linearCreateIssue.mock.calls[1]?.[2]).toBe('body')

    await call('linear.createIssue', { ...base, description: '   ' })
    expect(linearCreateIssue.mock.calls[2]?.[2]).toBeUndefined()

    await call('linear.createIssue', base)
    expect(linearCreateIssue.mock.calls[3]?.[2]).toBeUndefined()
  })
})
