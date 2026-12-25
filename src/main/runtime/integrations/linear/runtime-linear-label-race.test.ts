import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LinearIssueTaskUpdateRequest } from '../../../../shared/linear/agent-access'
import { createLinearClient } from '../../../linear/requests/linear-sdk'
import { setMainHttpClient } from '../../../network/http-client'
import { RuntimeLinearTaskFieldCommands } from './runtime-linear-task-field-commands'

const credential = { apiUrl: 'http://127.0.0.1:9/graphql', apiKey: 'lin_api_key' }

vi.mock('../../../linear/accounts/linear-account-client', () => ({
  isAuthError: () => false,
  getClients: async () => [
    { workspace: { id: 'workspace-1' }, credential, client: createLinearClient(credential) }
  ]
}))

const issue = { id: 'issue-1', identifier: 'ENG-1', title: 'Issue', url: '', labels: [] }
const teamLabels = ['bug', 'ui', 'urgent'].map((id) => ({ id, name: id }))
let labelIds: string[]
let teammateLabelIds: string[]
let sent: unknown[]

beforeEach(() => {
  sent = []
  setMainHttpClient({
    fetch: async (_url, init) => {
      const { query, variables } = JSON.parse(String(init?.body))
      if (query.includes('TeamLabels')) {
        const labels = { nodes: teamLabels, pageInfo: { hasNextPage: false } }
        return Response.json({ data: { team: { labels } } })
      }
      if (query.includes('IssueUpdate')) {
        const { input } = variables
        sent.push(input)
        labelIds = input.labelIds ?? [
          ...teammateLabelIds.filter((id) => !input.removedLabelIds?.includes(id)),
          ...(input.addedLabelIds ?? [])
        ]
        return Response.json({ data: { issueUpdate: { success: true } } })
      }
      const labels = { nodes: teamLabels.filter(({ id }) => labelIds.includes(id)) }
      return Response.json({
        data: { issue: { ...issue, team: { id: 'team-1' }, labelIds, labels } }
      })
    },
    proxySession: () => null
  })
})

afterEach(() => setMainHttpClient(null))

async function updateLabels(
  labelMode: LinearIssueTaskUpdateRequest['labelMode'],
  label: string,
  before: string[],
  changedByTeammate = before
) {
  labelIds = before
  teammateLabelIds = changedByTeammate
  const commands = new RuntimeLinearTaskFieldCommands({
    runtimeAvailable: () => true,
    showTerminal: () => Promise.reject(new Error('unused')),
    resolveWorkspaceSelector: () => Promise.reject(new Error('unused')),
    listResolvedWorktrees: async () => [],
    setWorktreeMeta: () => {},
    emitClientEvent: () => {}
  })
  vi.spyOn(commands, 'resolveLinearAgentWriteTarget').mockResolvedValue({
    issue,
    workspaceId: 'workspace-1'
  })
  const { current, meta } = await commands.linearIssueUpdateTask({
    operation: 'labels',
    labelMode,
    labels: [label]
  })
  return { labels: current.labels?.map(({ id }) => id), alreadySet: meta.alreadySet }
}

it('keeps labels a teammate changed while label add or remove runs', async () => {
  expect(await updateLabels('add', 'ui', ['bug'], ['urgent'])).toEqual({
    labels: ['ui', 'urgent'],
    alreadySet: false
  })
  expect(await updateLabels('remove', 'ui', ['bug', 'ui'], ['ui', 'urgent'])).toEqual({
    labels: ['urgent'],
    alreadySet: false
  })
  expect(await updateLabels('set', 'ui', ['bug'], ['urgent'])).toEqual({
    labels: ['ui'],
    alreadySet: false
  })
  expect(sent).toEqual([
    { addedLabelIds: ['ui'] },
    { removedLabelIds: ['ui'] },
    { labelIds: ['ui'] }
  ])
})

it('writes nothing for a label that is already as requested or unknown', async () => {
  expect(await updateLabels('add', 'bug', ['bug'])).toEqual({ labels: ['bug'], alreadySet: true })
  expect(await updateLabels('remove', 'ui', ['bug'])).toEqual({ labels: ['bug'], alreadySet: true })
  await expect(updateLabels('add', 'nope', ['bug'])).rejects.toMatchObject({
    code: 'linear_invalid_label'
  })
  expect(sent).toEqual([])
})
