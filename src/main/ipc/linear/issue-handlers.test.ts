import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const { createIssueMock, fakeClient } = vi.hoisted(() => {
  const createIssueMock = vi.fn()
  const fakeClient = { createIssue: createIssueMock, client: { rawRequest: vi.fn() } }
  return { createIssueMock, fakeClient }
})

vi.mock('../../linear/accounts/linear-account-client', () => ({
  getClients: async () => [
    { workspace: { id: 'workspace-1' }, client: fakeClient, credential: {} }
  ],
  isAuthError: () => false
}))
vi.mock('../../linear/accounts/linear-token-store', () => ({ clearToken: vi.fn(async () => {}) }))
vi.mock('../../linear/requests/linear-sdk', () => ({ createLinearClient: () => fakeClient }))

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

function lastCreateInput(): Record<string, unknown> {
  const call = createIssueMock.mock.calls.at(-1)
  if (!call) {
    throw new Error('Linear createIssue was not called')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock boundary; the recorded shape is produced by the code under test and only read here.
  return call[0] as Record<string, unknown>
}

describe('linear:createIssue argument boundaries', () => {
  beforeEach(() => {
    createIssueMock.mockReset()
    createIssueMock.mockImplementation(async (input: Record<string, unknown>) => ({
      success: true,
      issue: Promise.resolve({
        id: 'issue-1',
        identifier: 'ENG-1',
        title: input.title,
        url: 'https://linear.app/acme/issue/ENG-1'
      })
    }))
  })

  it('omits project and assignee from the create payload when the caller omits them', async () => {
    const invoke = createHandler()

    await expect(invoke({ teamId: 'team-1', title: 'Title' })).resolves.toMatchObject({ ok: true })
    const input = lastCreateInput()
    expect(input).not.toHaveProperty('projectId')
    expect(input).not.toHaveProperty('assigneeId')
    expect(input.templateId).toBeUndefined()
    expect(input.useDefaultTemplate).toBe(true)
  })

  it('preserves explicit null project and assignee clears in the create payload', async () => {
    const invoke = createHandler()

    await expect(
      invoke({
        teamId: 'team-1',
        title: 'Title',
        projectId: null,
        assigneeId: null
      })
    ).resolves.toMatchObject({ ok: true })
    const input = lastCreateInput()
    expect(input.projectId).toBeNull()
    expect(input.assigneeId).toBeNull()
  })

  it('sends an explicit empty description but omits omitted and whitespace-only descriptions', async () => {
    const invoke = createHandler()
    const invokeCreating = async (args: Record<string, unknown>) => {
      const before = createIssueMock.mock.calls.length
      await expect(invoke(args)).resolves.toMatchObject({ ok: true })
      expect(createIssueMock.mock.calls).toHaveLength(before + 1)
      return lastCreateInput()
    }

    expect(
      await invokeCreating({ teamId: 'team-1', title: 'Title', description: '' })
    ).toMatchObject({ description: '' })

    expect(await invokeCreating({ teamId: 'team-1', title: 'Title' })).not.toHaveProperty(
      'description'
    )

    // The desktop dialog sends whitespace-only text as a description; it stays unset there.
    expect(
      await invokeCreating({ teamId: 'team-1', title: 'Title', description: '   ' })
    ).not.toHaveProperty('description')

    expect(
      await invokeCreating({ teamId: 'team-1', title: 'Title', description: '  body  ' })
    ).toMatchObject({ description: 'body' })
  })

  it('rejects malformed project, assignee and template IDs before calling Linear', async () => {
    const invoke = createHandler()

    await expect(invoke({ teamId: 'team-1', title: 'Title', projectId: '   ' })).resolves.toEqual({
      ok: false,
      error: 'Invalid project ID'
    })
    await expect(invoke({ teamId: 'team-1', title: 'Title', assigneeId: '' })).resolves.toEqual({
      ok: false,
      error: 'Invalid assignee ID'
    })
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
