import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createIssue, createIssueForAgent } from './linear-issue-mutations'

const { createIssueMock, rawRequestMock, fakeClient } = vi.hoisted(() => {
  const createIssueMock = vi.fn()
  const rawRequestMock = vi.fn()
  const fakeClient = { createIssue: createIssueMock, client: { rawRequest: rawRequestMock } }
  return { createIssueMock, rawRequestMock, fakeClient }
})

vi.mock('../accounts/linear-account-client', () => ({
  getClients: async () => [
    { workspace: { id: 'workspace-1' }, client: fakeClient, credential: {} }
  ],
  isAuthError: () => false
}))
vi.mock('../accounts/linear-token-store', () => ({ clearToken: vi.fn(async () => {}) }))
vi.mock('../requests/linear-sdk', () => ({ createLinearClient: () => fakeClient }))

const WRITE_ID = '11111111-1111-4111-8111-111111111111'

function lastCreateInput(): Record<string, unknown> {
  const call = createIssueMock.mock.calls.at(-1)
  if (!call) {
    throw new Error('createIssue was not called')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock boundary; the recorded shape is produced by the code under test and only read here.
  return call[0] as Record<string, unknown>
}

describe('Linear issue creation templates', () => {
  beforeEach(() => {
    createIssueMock.mockReset()
    rawRequestMock.mockReset()
    createIssueMock.mockImplementation(async (input: Record<string, unknown>) => ({
      success: true,
      issue: Promise.resolve({
        id: 'issue-1',
        identifier: 'ABC-1',
        title: input.title,
        url: 'https://linear.app/acme/issue/ABC-1'
      })
    }))
    rawRequestMock.mockResolvedValue({
      data: {
        issue: {
          id: 'issue-1',
          identifier: 'ABC-1',
          title: 'Stored',
          description: null,
          url: 'https://linear.app/acme/issue/ABC-1',
          team: { id: 'team-1', key: 'ABC', name: 'Acme' },
          state: null,
          parent: null,
          project: null,
          assignee: null,
          priority: null,
          estimate: null,
          dueDate: null,
          labelIds: [],
          labels: { nodes: [] }
        }
      }
    })
  })

  it('createIssue applies the team default template while keeping manual values', async () => {
    const result = await createIssue('team-1', 'Manual title', 'Manual body', undefined, {
      labelIds: ['label-1']
    })

    expect(result.ok).toBe(true)
    const input = lastCreateInput()
    expect(input.useDefaultTemplate).toBe(true)
    expect(input).not.toHaveProperty('templateId')
    expect(input).not.toHaveProperty('projectId')
    expect(input).not.toHaveProperty('assigneeId')
    expect(input.title).toBe('Manual title')
    expect(input.description).toBe('Manual body')
    expect(input.labelIds).toEqual(['label-1'])
  })

  it('createIssue sends one explicit trimmed templateId with manual values', async () => {
    await createIssue('team-1', 'Manual title', 'Manual body', undefined, {
      templateId: '  template-1  ',
      labelIds: ['label-1']
    })

    const input = lastCreateInput()
    expect(input.templateId).toBe('template-1')
    expect(input).not.toHaveProperty('useDefaultTemplate')
    expect(input.title).toBe('Manual title')
    expect(input.description).toBe('Manual body')
    expect(input.labelIds).toEqual(['label-1'])
  })

  it('createIssue preserves explicit null project and assignee overrides', async () => {
    await createIssue('team-1', 'Title', undefined, undefined, {
      templateId: 'template-1',
      projectId: null,
      assigneeId: null
    })

    const input = lastCreateInput()
    expect(input.templateId).toBe('template-1')
    expect(input.projectId).toBeNull()
    expect(input.assigneeId).toBeNull()
  })

  it('createIssue sends an explicit empty description so it overrides the template', async () => {
    await createIssue('team-1', 'Title', '', undefined, { templateId: 'template-1' })

    expect(lastCreateInput().description).toBe('')
  })

  it('createIssue omits the description when none was supplied', async () => {
    await createIssue('team-1', 'Title', undefined, undefined, { templateId: 'template-1' })

    expect(lastCreateInput()).not.toHaveProperty('description')
  })

  it('createIssueForAgent sends an explicit empty description so it overrides the template', async () => {
    await createIssueForAgent('team-1', 'Agent title', '', 'workspace-1', {
      id: WRITE_ID,
      templateId: 'template-2'
    })

    expect(lastCreateInput().description).toBe('')
  })

  it('createIssueForAgent omits the description when none was supplied', async () => {
    await createIssueForAgent('team-1', 'Agent title', undefined, 'workspace-1', {
      id: WRITE_ID
    })

    expect(lastCreateInput()).not.toHaveProperty('description')
  })

  it('createIssue rejects conflicting template fields and malformed template IDs', async () => {
    await expect(
      createIssue('team-1', 'Title', undefined, undefined, {
        templateId: 'template-1',
        useDefaultTemplate: true
      })
    ).resolves.toEqual({
      ok: false,
      error: 'Use either templateId or useDefaultTemplate, not both'
    })
    await expect(
      createIssue('team-1', 'Title', undefined, undefined, { templateId: '   ' })
    ).resolves.toEqual({ ok: false, error: 'Invalid template ID' })
    expect(createIssueMock).not.toHaveBeenCalled()
  })

  it('createIssue sends no template fields when the default template is opted out', async () => {
    await createIssue('team-1', 'Title', undefined, undefined, { useDefaultTemplate: false })

    const input = lastCreateInput()
    expect(input).not.toHaveProperty('templateId')
    expect(input).not.toHaveProperty('useDefaultTemplate')
  })

  it('createIssueForAgent applies the team default template', async () => {
    await createIssueForAgent('team-1', 'Agent title', undefined, 'workspace-1', {
      id: WRITE_ID
    })

    const input = lastCreateInput()
    expect(input.useDefaultTemplate).toBe(true)
    expect(input).not.toHaveProperty('templateId')
  })

  it('createIssueForAgent sends one explicit templateId with manual values and null overrides', async () => {
    await createIssueForAgent('team-1', 'Agent title', 'Agent body', 'workspace-1', {
      id: WRITE_ID,
      templateId: 'template-2',
      labelIds: ['label-9'],
      projectId: null,
      assigneeId: null
    })

    const input = lastCreateInput()
    expect(input.templateId).toBe('template-2')
    expect(input).not.toHaveProperty('useDefaultTemplate')
    expect(input.description).toBe('Agent body')
    expect(input.labelIds).toEqual(['label-9'])
    expect(input.projectId).toBeNull()
    expect(input.assigneeId).toBeNull()
  })

  it('createIssueForAgent rejects conflicting template fields and malformed template IDs', async () => {
    await expect(
      createIssueForAgent('team-1', 'Agent title', undefined, 'workspace-1', {
        id: WRITE_ID,
        templateId: 'template-2',
        useDefaultTemplate: true
      })
    ).rejects.toThrow('Use either templateId or useDefaultTemplate, not both')
    await expect(
      createIssueForAgent('team-1', 'Agent title', undefined, 'workspace-1', {
        id: WRITE_ID,
        templateId: '   '
      })
    ).rejects.toThrow('Invalid template ID')
    expect(createIssueMock).not.toHaveBeenCalled()
  })
})
