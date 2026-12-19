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
    const lastParams = () => {
      const last = linearIssueCreate.mock.calls.at(-1)
      if (!last) {
        throw new Error('linearIssueCreate was not called')
      }
      return last[0]
    }

    await expect(call('linear.issueCreate', { title: 'Title', body: '' })).resolves.toMatchObject({
      ok: true
    })
    expect(linearIssueCreate).toHaveBeenCalledTimes(1)
    expect(lastParams()).toMatchObject({ body: '' })

    await expect(call('linear.issueCreate', { title: 'Title' })).resolves.toMatchObject({
      ok: true
    })
    expect(linearIssueCreate).toHaveBeenCalledTimes(2)
    expect(lastParams().body).toBeUndefined()

    await expect(
      call('linear.issueCreate', { title: 'Title', body: '   ' })
    ).resolves.toMatchObject({ ok: true })
    expect(linearIssueCreate).toHaveBeenCalledTimes(3)
    expect(lastParams().body).toBeUndefined()
  })

  it('desktop linear.createIssue preserves explicit empty description, trims text, and omits blank descriptions', async () => {
    const { call, linearCreateIssue } = createHarness()
    const base = { teamId: 'team-1', title: 'Title' }
    const lastDescription = () => {
      const last = linearCreateIssue.mock.calls.at(-1)
      if (!last) {
        throw new Error('linearCreateIssue was not called')
      }
      return last[2]
    }

    await expect(call('linear.createIssue', { ...base, description: '' })).resolves.toMatchObject({
      ok: true
    })
    expect(linearCreateIssue).toHaveBeenCalledTimes(1)
    expect(lastDescription()).toBe('')

    await expect(
      call('linear.createIssue', { ...base, description: '  body  ' })
    ).resolves.toMatchObject({ ok: true })
    expect(linearCreateIssue).toHaveBeenCalledTimes(2)
    expect(lastDescription()).toBe('body')

    await expect(
      call('linear.createIssue', { ...base, description: '   ' })
    ).resolves.toMatchObject({ ok: true })
    expect(linearCreateIssue).toHaveBeenCalledTimes(3)
    expect(lastDescription()).toBeUndefined()

    await expect(call('linear.createIssue', base)).resolves.toMatchObject({ ok: true })
    expect(linearCreateIssue).toHaveBeenCalledTimes(4)
    expect(lastDescription()).toBeUndefined()
  })
})
