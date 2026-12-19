import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const { createIssueMock } = vi.hoisted(() => ({ createIssueMock: vi.fn() }))

vi.mock('../../linear/issues/linear-issue-mutations', () => ({
  createIssue: createIssueMock,
  updateIssue: vi.fn()
}))

import { registerLinearIssueHandlers } from './issue-handlers'

function createHandler(): (args: unknown) => Promise<unknown> {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
  registerLinearIssueHandlers(ipc)
  const listener = handlers.get('linear:createIssue')
  if (!listener) {
    throw new Error('linear:createIssue handler was not registered')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler never reads its event.
  const event = {} as IpcMainInvokeEvent
  return (args) => Promise.resolve(listener(event, args))
}

describe('linear:createIssue argument boundaries', () => {
  beforeEach(() => {
    createIssueMock.mockReset()
    createIssueMock.mockResolvedValue({
      ok: true,
      id: 'issue-1',
      identifier: 'ENG-1',
      title: 'Title',
      url: 'https://linear.app/acme/issue/ENG-1'
    })
  })

  it('omits project and assignee when the caller omits them', async () => {
    const invoke = createHandler()

    await invoke({ teamId: 'team-1', title: 'Title' })

    const options = createIssueMock.mock.calls.at(-1)?.[4] as Record<string, unknown>
    expect(options).not.toHaveProperty('projectId')
    expect(options).not.toHaveProperty('assigneeId')
    expect(options.templateId).toBeUndefined()
  })

  it('preserves explicit null project and assignee overrides', async () => {
    const invoke = createHandler()

    await invoke({
      teamId: 'team-1',
      title: 'Title',
      projectId: null,
      assigneeId: null
    })

    const options = createIssueMock.mock.calls.at(-1)?.[4] as Record<string, unknown>
    expect(options.projectId).toBeNull()
    expect(options.assigneeId).toBeNull()
  })

  it('rejects malformed template IDs', async () => {
    const invoke = createHandler()

    await expect(invoke({ teamId: 'team-1', title: 'Title', templateId: 42 })).resolves.toEqual({
      ok: false,
      error: 'Invalid template ID'
    })
    await expect(invoke({ teamId: 'team-1', title: 'Title', templateId: '   ' })).resolves.toEqual({
      ok: false,
      error: 'Invalid template ID'
    })
    expect(createIssueMock).not.toHaveBeenCalled()
  })
})
