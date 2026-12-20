import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LinearWriteFailure,
  type LinearIssueWriteRecord
} from '../../../linear/issues/linear-issue-write-support'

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

import { parseArgs } from '../../../../cli/arguments/args'
import { buildLinearCreateRequest } from '../../../../cli/linear/linear-create-request'
import { linearCreateTemplateApplied } from './linear-create-field-intent'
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
  vi.spyOn(commands, 'resolveLinearCreateFields').mockImplementation(async (params) => ({
    labelIds: ['manual'],
    templateApplied: linearCreateTemplateApplied(params)
  }))
}

function failUnconfirmedCreate(): void {
  createIssueForAgentMock.mockImplementation(async (...args: unknown[]) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock boundary; the options object is built by the code under test and only beforeInvoke is read.
    const options = args[4] as { beforeInvoke?: () => void }
    options.beforeInvoke?.()
    throw new LinearWriteFailure('unconfirmed', 'lost response')
  })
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
        labelIds: ['manual'],
        templateApplied: true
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

  it('requires exact labels when templates were opted out', async () => {
    const commands = createCommands()
    stubCreateResolution(commands)
    expect(
      commands.linearCreatedIssueMatchesIntent(createdIssue(['manual', 'template']), {
        labelIds: ['manual'],
        templateApplied: false
      })
    ).toBe(false)
    expect(
      commands.linearCreatedIssueMatchesIntent(createdIssue(['manual']), {
        labelIds: ['manual'],
        templateApplied: false
      })
    ).toBe(true)
    getIssueByUuidForAgentMock.mockResolvedValue(createdIssue(['manual', 'template']))

    await expect(
      commands.linearIssueCreate({
        title: 'Title',
        teamInput: 'ENG',
        labels: ['manual'],
        useDefaultTemplate: false,
        writeId: WRITE_ID
      })
    ).rejects.toMatchObject({ code: 'linear_invalid_write_id' })
  })

  it('preserves an explicit empty label set in create fields while omitted labels stay unset', async () => {
    const commands = createCommands()
    const team = { id: 'team-1', workspaceId: 'workspace-1' }

    await expect(commands.resolveLinearCreateFields({ labels: [] }, team)).resolves.toMatchObject({
      labelIds: []
    })
    await expect(commands.resolveLinearCreateFields({}, team)).resolves.not.toHaveProperty(
      'labelIds'
    )
  })

  it('rejects a same-write-ID retry bearing extra labels when the requested set is explicitly empty', async () => {
    const commands = createCommands()
    stubCreateResolution(commands)
    vi.spyOn(commands, 'resolveLinearCreateFields').mockResolvedValue({
      labelIds: [],
      templateApplied: false
    })
    getIssueByUuidForAgentMock.mockResolvedValue(createdIssue(['template']))

    await expect(
      commands.linearIssueCreate({
        title: 'Title',
        teamInput: 'ENG',
        labels: [],
        useDefaultTemplate: false,
        writeId: WRITE_ID
      })
    ).rejects.toMatchObject({ code: 'linear_invalid_write_id' })
    expect(createIssueForAgentMock).not.toHaveBeenCalled()
  })

  it('accepts a same-write-ID CLI retry that gained a label when labels were omitted with templates opted out', async () => {
    const commands = createCommands()
    vi.spyOn(commands, 'resolveLinearCreateTeam').mockResolvedValue({
      id: 'team-1',
      key: 'ENG',
      name: 'Engineering',
      workspaceId: 'workspace-1'
    })
    getIssueByUuidForAgentMock.mockResolvedValue(createdIssue(['added-later'], 'existing-1'))
    const parsed = parseArgs([
      'linear',
      'create',
      '--title',
      'Title',
      '--no-default-template',
      '--write-id',
      WRITE_ID
    ])
    const request = await buildLinearCreateRequest(parsed.flags, '/repo', false)

    const result = await commands.linearIssueCreate(request)

    expect(result.issue.id).toBe('existing-1')
    expect(result.meta.deduplicated).toBe(true)
    expect(createIssueForAgentMock).not.toHaveBeenCalled()
  })

  it('pins --no-labels for an explicit empty label set and no label token when labels are omitted', async () => {
    const commands = createCommands()
    vi.spyOn(commands, 'resolveLinearCreateTeam').mockResolvedValue({
      id: 'team-1',
      key: 'ENG',
      name: 'Engineering',
      workspaceId: 'workspace-1'
    })
    failUnconfirmedCreate()

    const capture = async (labels: string[] | undefined) => {
      let error: unknown
      try {
        await commands.linearIssueCreate({
          title: 'Title',
          teamInput: 'ENG',
          ...(labels !== undefined ? { labels } : {}),
          useDefaultTemplate: false,
          writeId: WRITE_ID
        })
      } catch (caught) {
        error = caught
      }
      expect(error).toMatchObject({ code: 'linear_write_unconfirmed' })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads the error payload this code produces; optional chaining falls back when absent.
      return (error as { data?: { nextSteps?: string[] } }).data?.nextSteps?.[0] ?? ''
    }

    const omittedRetry = await capture(undefined)
    expect(omittedRetry).toContain('--no-default-template')
    expect(omittedRetry).not.toContain('--label')

    const emptyRetry = await capture([])
    expect(emptyRetry).toContain('--no-default-template')
    expect(emptyRetry).toMatch(/--no-labels(?=[\s`]|$)/)
    expect(emptyRetry).not.toMatch(/--label=/)
  })

  it('omits the label token when replaying an empty manual label set with a template', async () => {
    const commands = createCommands()
    vi.spyOn(commands, 'resolveLinearCreateTeam').mockResolvedValue({
      id: 'team-1',
      key: 'ENG',
      name: 'Engineering',
      workspaceId: 'workspace-1'
    })
    vi.spyOn(commands, 'resolveLinearCreateFields').mockResolvedValue({
      labelIds: [],
      templateApplied: true
    })
    failUnconfirmedCreate()

    let error: unknown
    try {
      await commands.linearIssueCreate({
        title: 'Title',
        teamInput: 'ENG',
        labels: [],
        templateId: 'template-1',
        writeId: WRITE_ID
      })
    } catch (caught) {
      error = caught
    }

    expect(error).toMatchObject({ code: 'linear_write_unconfirmed' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads the error payload this code produces; optional chaining falls back when absent.
    const retry = (error as { data?: { nextSteps?: string[] } }).data?.nextSteps?.[0] ?? ''
    expect(retry).toContain('--template=template-1')
    expect(retry).not.toContain('--no-labels')
    expect(retry).not.toMatch(/--label=/)
  })

  it('pins an explicit template ID into the unconfirmed retry command', async () => {
    const commands = createCommands()
    stubCreateResolution(commands)
    failUnconfirmedCreate()

    await expect(
      commands.linearIssueCreate({
        title: 'Title',
        teamInput: 'ENG',
        templateId: 'template-1',
        writeId: WRITE_ID
      })
    ).rejects.toMatchObject({
      code: 'linear_write_unconfirmed',
      data: {
        templateId: 'template-1',
        nextSteps: [expect.stringContaining('--template=template-1')]
      }
    })
  })

  it('forwards explicit null clears to the create mutation', async () => {
    const commands = createCommands()
    vi.spyOn(commands, 'resolveLinearCreateTeam').mockResolvedValue({
      id: 'team-1',
      key: 'ENG',
      name: 'Engineering',
      workspaceId: 'workspace-1'
    })
    createIssueForAgentMock.mockResolvedValue(createdIssue([]))

    const result = await commands.linearIssueCreate({
      title: 'Title',
      teamInput: 'ENG',
      assignee: null,
      estimate: null,
      dueDate: null,
      projectInput: null
    })

    expect(result.issue.id).toBe('issue-1')
    expect(createIssueForAgentMock).toHaveBeenCalledWith(
      'team-1',
      'Title',
      undefined,
      'workspace-1',
      expect.objectContaining({
        assigneeId: null,
        estimate: null,
        dueDate: null,
        projectId: null
      })
    )
  })

  it('forwards an explicit empty body to the create mutation', async () => {
    const commands = createCommands()
    vi.spyOn(commands, 'resolveLinearCreateTeam').mockResolvedValue({
      id: 'team-1',
      key: 'ENG',
      name: 'Engineering',
      workspaceId: 'workspace-1'
    })
    createIssueForAgentMock.mockResolvedValue(createdIssue([]))

    await commands.linearIssueCreate({ title: 'Title', teamInput: 'ENG', body: '' })

    expect(createIssueForAgentMock).toHaveBeenCalledWith(
      'team-1',
      'Title',
      '',
      'workspace-1',
      expect.anything()
    )
  })

  it('treats a whitespace-only body as omitted for the mutation', async () => {
    const commands = createCommands()
    vi.spyOn(commands, 'resolveLinearCreateTeam').mockResolvedValue({
      id: 'team-1',
      key: 'ENG',
      name: 'Engineering',
      workspaceId: 'workspace-1'
    })
    createIssueForAgentMock.mockResolvedValue(createdIssue([]))

    await commands.linearIssueCreate({ title: 'Title', teamInput: 'ENG', body: '   ' })

    expect(createIssueForAgentMock).toHaveBeenCalledWith(
      'team-1',
      'Title',
      undefined,
      'workspace-1',
      expect.anything()
    )
  })

  it('pins --body= for an explicit empty body and --body-file - for a supplied body on unconfirmed retry', async () => {
    const commands = createCommands()
    stubCreateResolution(commands)
    failUnconfirmedCreate()

    const capture = async (body: string | undefined) => {
      let error: unknown
      try {
        await commands.linearIssueCreate({
          title: 'Title',
          teamInput: 'ENG',
          ...(body !== undefined ? { body } : {}),
          writeId: WRITE_ID
        })
      } catch (caught) {
        error = caught
      }
      expect(error).toMatchObject({ code: 'linear_write_unconfirmed' })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads the error payload this code produces; optional chaining falls back when absent.
      const command = (error as { data?: { nextSteps?: string[] } }).data?.nextSteps?.[0] ?? ''
      expect(command).toContain('orca linear create')
      return command
    }

    const emptyRetry = await capture('')
    expect(emptyRetry).toContain('--body=')
    expect(emptyRetry).not.toContain('--body-file -')
    expect(emptyRetry).not.toContain('Pipe the same body')

    const bodyRetry = await capture('text')
    expect(bodyRetry).toContain('--body-file -')
    expect(bodyRetry).toContain('Pipe the same body')

    const omittedRetry = await capture(undefined)
    expect(omittedRetry).not.toContain('--body')

    const whitespaceRetry = await capture('   ')
    expect(whitespaceRetry).not.toContain('--body')
  })

  it('leaves clearable fields unset on create so template defaults can apply', async () => {
    const commands = createCommands()
    vi.spyOn(commands, 'resolveLinearCreateTeam').mockResolvedValue({
      id: 'team-1',
      key: 'ENG',
      name: 'Engineering',
      workspaceId: 'workspace-1'
    })
    createIssueForAgentMock.mockResolvedValue(createdIssue([]))

    await commands.linearIssueCreate({ title: 'Title', teamInput: 'ENG' })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock boundary; the recorded shape is produced by the code under test and only read here.
    const options = createIssueForAgentMock.mock.calls[0]?.[4] as Record<string, unknown>
    expect(options).not.toHaveProperty('assigneeId')
    expect(options).not.toHaveProperty('estimate')
    expect(options).not.toHaveProperty('dueDate')
    expect(options).not.toHaveProperty('projectId')
  })

  it('pins explicit null clears into the unconfirmed retry command', async () => {
    const commands = createCommands()
    vi.spyOn(commands, 'resolveLinearCreateTeam').mockResolvedValue({
      id: 'team-1',
      key: 'ENG',
      name: 'Engineering',
      workspaceId: 'workspace-1'
    })
    failUnconfirmedCreate()

    let error: unknown
    try {
      await commands.linearIssueCreate({
        title: 'Title',
        teamInput: 'ENG',
        assignee: null,
        estimate: null,
        dueDate: null,
        projectInput: null,
        writeId: WRITE_ID
      })
    } catch (caught) {
      error = caught
    }
    expect(error).toMatchObject({ code: 'linear_write_unconfirmed' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads the error payload this code produces; optional chaining falls back when absent.
    const nextSteps = (error as { data?: { nextSteps?: string[] } }).data?.nextSteps ?? []
    expect(nextSteps[0]).toContain('--assignee=null')
    expect(nextSteps[0]).toContain('--estimate=null')
    expect(nextSteps[0]).toContain('--due-date=null')
    expect(nextSteps[0]).toContain('--project=null')
  })

  it('leaves omitted clearable fields out of the unconfirmed retry command', async () => {
    const commands = createCommands()
    vi.spyOn(commands, 'resolveLinearCreateTeam').mockResolvedValue({
      id: 'team-1',
      key: 'ENG',
      name: 'Engineering',
      workspaceId: 'workspace-1'
    })
    failUnconfirmedCreate()

    let error: unknown
    try {
      await commands.linearIssueCreate({
        title: 'Title',
        teamInput: 'ENG',
        writeId: WRITE_ID
      })
    } catch (caught) {
      error = caught
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads the error payload this code produces; optional chaining falls back when absent.
    const nextSteps = (error as { data?: { nextSteps?: string[] } }).data?.nextSteps ?? []
    expect(nextSteps[0]).not.toContain('--assignee=')
    expect(nextSteps[0]).not.toContain('--estimate=')
    expect(nextSteps[0]).not.toContain('--due-date=')
    expect(nextSteps[0]).not.toContain('--project=')
  })

  it('pins --no-default-template into the unconfirmed retry command', async () => {
    const commands = createCommands()
    stubCreateResolution(commands)
    failUnconfirmedCreate()

    let error: unknown
    try {
      await commands.linearIssueCreate({
        title: 'Title',
        teamInput: 'ENG',
        useDefaultTemplate: false,
        writeId: WRITE_ID
      })
    } catch (caught) {
      error = caught
    }
    expect(error).toMatchObject({
      code: 'linear_write_unconfirmed',
      data: {
        useDefaultTemplate: false,
        nextSteps: [expect.stringContaining('--no-default-template')]
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads the error payload this code produces; optional chaining falls back when absent.
    const nextSteps = (error as { data?: { nextSteps?: string[] } }).data?.nextSteps ?? []
    expect(nextSteps[0]).not.toContain('--template=')
  })
})
