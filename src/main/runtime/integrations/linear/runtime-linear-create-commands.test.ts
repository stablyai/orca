import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinearIssueWriteRecord } from '../../../linear/issues/linear-issue-write-support'

const { createIssueForAgentMock, getIssueByUuidForAgentMock } = vi.hoisted(() => ({
  createIssueForAgentMock: vi.fn(),
  getIssueByUuidForAgentMock: vi.fn()
}))

vi.mock('../../../linear/issues/linear-issue-mutations', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createIssueForAgent: createIssueForAgentMock
}))

vi.mock('../../../linear/issues/linear-issue-lookups', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getIssueByUuidForAgent: getIssueByUuidForAgentMock
}))

import { RuntimeLinearCreateCommands } from './runtime-linear-create-commands'

const WRITE_ID = '11111111-1111-4111-8111-111111111111'

function createdIssue(labelIds: string[], id = 'issue-1'): LinearIssueWriteRecord {
  return {
    id,
    identifier: 'ENG-1',
    title: 'Title',
    url: 'https://linear.app/acme/issue/ENG-1',
    team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
    state: null,
    parent: null,
    labelIds
  }
}

function createCommands(): RuntimeLinearCreateCommands {
  const unused = (): never => {
    throw new Error('not used by create tests')
  }
  return new RuntimeLinearCreateCommands({
    runtimeAvailable: () => true,
    showTerminal: unused,
    resolveWorkspaceSelector: unused,
    listResolvedWorktrees: async () => [],
    setWorktreeMeta: unused,
    emitClientEvent: unused
  })
}

function stubCreateResolution(commands: RuntimeLinearCreateCommands): void {
  vi.spyOn(commands, 'resolveLinearCreateTeam').mockResolvedValue({
    id: 'team-1',
    key: 'ENG',
    name: 'Engineering',
    workspaceId: 'workspace-1'
  })
  vi.spyOn(commands, 'resolveLinearCreateFields').mockResolvedValue({ labelIds: ['manual'] })
}

describe('RuntimeLinearCreateCommands label confirmation', () => {
  beforeEach(() => {
    createIssueForAgentMock.mockReset()
    getIssueByUuidForAgentMock.mockReset()
  })

  it('confirms a created issue when Linear merges template labels with manual labels', async () => {
    const commands = createCommands()
    stubCreateResolution(commands)
    createIssueForAgentMock.mockResolvedValue(createdIssue(['manual', 'template']))

    const result = await commands.linearIssueCreate({
      title: 'Title',
      teamInput: 'ENG',
      labels: ['manual'],
      templateId: 'template-1'
    })

    expect(result.meta.deduplicated).toBe(false)
    expect(result.issue.labelIds).toEqual(['manual', 'template'])
    expect(createIssueForAgentMock).toHaveBeenCalledWith(
      'team-1',
      'Title',
      undefined,
      'workspace-1',
      expect.objectContaining({
        templateId: 'template-1',
        labelIds: ['manual']
      })
    )
  })

  it('deduplicates a same-write-ID retry when Linear added template labels', async () => {
    const commands = createCommands()
    stubCreateResolution(commands)
    getIssueByUuidForAgentMock.mockResolvedValue(createdIssue(['manual', 'template'], 'existing-1'))

    const result = await commands.linearIssueCreate({
      title: 'Title',
      teamInput: 'ENG',
      labels: ['manual'],
      templateId: 'template-1',
      writeId: WRITE_ID
    })

    expect(result.issue.id).toBe('existing-1')
    expect(result.meta.deduplicated).toBe(true)
    expect(createIssueForAgentMock).not.toHaveBeenCalled()
  })

  it('rejects a matching write when requested manual labels are missing', async () => {
    const commands = createCommands()
    stubCreateResolution(commands)
    getIssueByUuidForAgentMock.mockResolvedValue(createdIssue(['template']))

    expect(
      commands.linearCreatedIssueMatchesIntent(createdIssue(['template']), {
        labelIds: ['manual']
      })
    ).toBe(false)
    await expect(
      commands.linearIssueCreate({
        title: 'Title',
        teamInput: 'ENG',
        labels: ['manual'],
        templateId: 'template-1',
        writeId: WRITE_ID
      })
    ).rejects.toMatchObject({ code: 'linear_invalid_write_id' })
    expect(createIssueForAgentMock).not.toHaveBeenCalled()
  })
})
