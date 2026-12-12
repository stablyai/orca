import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JIRA_HANDLERS } from './jira'

function makeContext(entries: [string, string | boolean][]) {
  const calls: { method: string; params: unknown }[] = []
  const client = {
    call: async (method: string, params?: unknown) => {
      calls.push({ method, params })
      if (method === 'status.get') {
        return { result: { capabilities: ['jira.agent-access.v1'] } }
      }
      if (method === 'jira.status') {
        return {
          result: {
            selectedSiteId: 'site-1',
            sites: [{ id: 'site-1', siteUrl: 'https://acme.atlassian.net' }]
          }
        }
      }
      if (method === 'jira.listIssues') {
        return { result: [] }
      }
      if (method === 'jira.listTransitions') {
        return { result: [{ id: '31', name: 'Done', to: { name: 'Done' } }] }
      }
      if (method === 'jira.updateIssue') {
        return { result: { ok: true } }
      }
      if (method === 'jira.listProjects') {
        return { result: [{ id: '10000', key: 'ENG', name: 'Engineering' }] }
      }
      if (method === 'jira.createIssue') {
        return { result: { ok: true, key: 'ENG-1', url: 'https://acme.atlassian.net/browse/ENG-1' } }
      }
      return { result: [] }
    }
  }
  return {
    calls,
    context: {
      flags: new Map<string, string | boolean>(entries),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests stub only client.call.
      client: client as never,
      cwd: '/',
      json: true,
      rawArgs: []
    }
  }
}

beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('orca jira blank flag validation', () => {
  it('rejects empty --filter on jira list instead of dropping it', async () => {
    const { calls, context } = makeContext([['filter', '']])
    await expect(JIRA_HANDLERS['jira list'](context)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: '--filter must be assigned, reported, all or done.'
    })
    expect(calls).toEqual([])
  })

  it('rejects whitespace-only --project and --type on jira project commands', async () => {
    const types = makeContext([['project', '   ']])
    await expect(JIRA_HANDLERS['jira project types'](types.context)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Missing required --project'
    })
    expect(types.calls).toEqual([])

    const fieldsProject = makeContext([
      ['project', '   '],
      ['type', '10001']
    ])
    await expect(JIRA_HANDLERS['jira project fields'](fieldsProject.context)).rejects.toMatchObject(
      {
        code: 'invalid_argument',
        message: 'Missing required --project'
      }
    )
    expect(fieldsProject.calls).toEqual([])

    const fieldsType = makeContext([
      ['project', 'ENG'],
      ['type', '   ']
    ])
    await expect(JIRA_HANDLERS['jira project fields'](fieldsType.context)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Missing required --type'
    })
    expect(fieldsType.calls).toEqual([])
  })

  it.each<[string, [string, string][], string]>([
    [
      'empty --to-id alongside --to',
      [
        ['key', 'ENG-1'],
        ['to', 'Done'],
        ['to-id', '']
      ],
      'Missing value for --to-id'
    ],
    [
      'whitespace-only --to-id alongside --to',
      [
        ['key', 'ENG-1'],
        ['to', 'Done'],
        ['to-id', '   ']
      ],
      'Missing value for --to-id'
    ],
    [
      'empty --to alongside --to-id',
      [
        ['key', 'ENG-1'],
        ['to', ''],
        ['to-id', '31']
      ],
      'Missing value for --to'
    ]
  ])('rejects %s on jira status set before calling the host', async (_label, entries, message) => {
    const { calls, context } = makeContext(entries)
    await expect(JIRA_HANDLERS['jira status set'](context)).rejects.toMatchObject({
      code: 'invalid_argument',
      message
    })
    expect(calls).toEqual([])
  })

  it.each([
    ['empty --user-field', ''],
    ['whitespace-only --user-field', '   '],
    ['trailing empty --user-field', 'customfield_1\u0000']
  ])('rejects %s on jira create before calling the host', async (_label, value) => {
    const { calls, context } = makeContext([
      ['project', 'ENG'],
      ['type', '10001'],
      ['title', 'Fix bug'],
      ['user-field', value]
    ])
    await expect(JIRA_HANDLERS['jira create'](context)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Missing value for --user-field'
    })
    expect(calls).toEqual([])
  })
})
