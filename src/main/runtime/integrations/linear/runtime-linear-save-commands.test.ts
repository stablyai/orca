import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinearIssueWriteRecord } from '../../../linear/issues/linear-issue-write-support'
import { RuntimeLinearSaveCommands } from './runtime-linear-save-commands'

const { updateIssueForAgentMock } = vi.hoisted(() => ({ updateIssueForAgentMock: vi.fn() }))

vi.mock('../../../linear/issues/linear-issue-mutations', () => ({
  updateIssueForAgent: updateIssueForAgentMock
}))

function storedIssue(description: string): LinearIssueWriteRecord {
  return {
    id: 'issue-1',
    identifier: 'ABC-1',
    title: 'Title',
    description,
    url: 'https://linear.app/acme/issue/ABC-1',
    team: { id: 'team-1', key: 'ABC', name: 'Acme' },
    state: null,
    parent: null
  }
}

function createCommands(stored: LinearIssueWriteRecord): RuntimeLinearSaveCommands {
  const unused = (): never => {
    throw new Error('not used by save-issue')
  }
  const commands = new RuntimeLinearSaveCommands({
    runtimeAvailable: () => true,
    showTerminal: unused,
    resolveWorkspaceSelector: unused,
    listResolvedWorktrees: async () => [],
    setWorktreeMeta: unused,
    emitClientEvent: unused
  })
  vi.spyOn(commands, 'resolveLinearAgentWriteTarget').mockResolvedValue({
    issue: {
      id: stored.id,
      identifier: stored.identifier,
      title: stored.title,
      url: stored.url,
      labels: []
    },
    workspaceId: 'workspace-1'
  })
  vi.spyOn(commands, 'readLinearAgentIssueWriteRecord').mockResolvedValue(stored)
  return commands
}

describe('RuntimeLinearSaveCommands.linearSaveIssue', () => {
  beforeEach(() => {
    updateIssueForAgentMock.mockReset()
  })

  it('skips the write when a rerun differs from the stored description only by bullet marker', async () => {
    const stored = storedIssue('Steps:\n\n* one\n* two')
    const commands = createCommands(stored)

    const result = await commands.linearSaveIssue({
      input: 'ABC-1',
      description: 'Steps:\n\n- one\n- two'
    })

    expect(updateIssueForAgentMock).not.toHaveBeenCalled()
    expect(result.issue).toBe(stored)
  })

  it('sends a whitespace-only edit and confirms it against the re-serialized description', async () => {
    const stored = storedIssue('a  b')
    const commands = createCommands(stored)
    updateIssueForAgentMock.mockResolvedValue(stored)

    const result = await commands.linearSaveIssue({ input: 'ABC-1', description: 'a b' })

    expect(updateIssueForAgentMock).toHaveBeenCalledTimes(1)
    expect(result.issue).toBe(stored)
  })

  it('passes explicit null clears through on create instead of omitting them', async () => {
    const stored = storedIssue('')
    const commands = createCommands(stored)
    const create = vi.spyOn(commands, 'linearIssueCreate').mockResolvedValue({
      issue: stored,
      meta: { workspaceId: 'workspace-1', writeId: 'write-1', deduplicated: false }
    })

    const result = await commands.linearSaveIssue({
      team: 'ABC',
      title: 'New issue',
      assignee: null,
      estimate: null,
      dueDate: null,
      project: null
    })

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        assignee: null,
        estimate: null,
        dueDate: null,
        projectInput: null
      }),
      undefined
    )
    expect(result.meta.created).toBe(true)
  })

  it('omits clearable fields on create when the request leaves them unset', async () => {
    const stored = storedIssue('')
    const commands = createCommands(stored)
    const create = vi.spyOn(commands, 'linearIssueCreate').mockResolvedValue({
      issue: stored,
      meta: { workspaceId: 'workspace-1', writeId: 'write-1', deduplicated: false }
    })

    await commands.linearSaveIssue({ team: 'ABC', title: 'New issue' })

    const params = create.mock.calls[0]?.[0]
    expect(params?.assignee).toBeUndefined()
    expect(params?.estimate).toBeUndefined()
    expect(params?.dueDate).toBeUndefined()
    expect(params?.projectInput).toBeUndefined()
    expect(params?.useDefaultTemplate).toBeUndefined()
  })

  it('opts out of the default template on create when labels are supplied so the set stays exact', async () => {
    const stored = storedIssue('')
    const commands = createCommands(stored)
    const create = vi.spyOn(commands, 'linearIssueCreate').mockResolvedValue({
      issue: stored,
      meta: { workspaceId: 'workspace-1', writeId: 'write-1', deduplicated: false }
    })

    await commands.linearSaveIssue({ team: 'ABC', title: 'New issue', labels: ['label-1'] })

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ labels: ['label-1'], useDefaultTemplate: false }),
      undefined
    )

    await commands.linearSaveIssue({ team: 'ABC', title: 'New issue', labels: [] })

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ labels: [], useDefaultTemplate: false }),
      undefined
    )
  })

  it('writes a trailing-newline edit and confirms the re-serialized list', async () => {
    const stored = storedIssue('* one\n* two')
    const commands = createCommands(stored)
    updateIssueForAgentMock.mockResolvedValue(stored)

    const result = await commands.linearSaveIssue({ input: 'ABC-1', description: '- one\n- two\n' })

    expect(updateIssueForAgentMock).toHaveBeenCalledTimes(1)
    expect(result.issue).toBe(stored)
  })
})
