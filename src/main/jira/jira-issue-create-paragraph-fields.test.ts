import { expect, it, vi } from 'vitest'
import { buildJiraCreateTextAdf } from '../../shared/jira/jira-create-adf'
import type { JiraAuthType } from '../../shared/jira/jira-types'

const { getClients, jiraRequest } = vi.hoisted(() => ({
  getClients: vi.fn(),
  jiraRequest: vi.fn()
}))
vi.mock('./client', () => ({ getClients, clearToken: vi.fn(), isAuthError: () => false }))
vi.mock('./authenticated-request', () => ({ apiBasePath: () => '/rest/api', jiraRequest }))

import { createIssue } from './jira-issue-mutations'

async function createdFields(
  authType: JiraAuthType,
  customFields: Record<string, unknown> = {
    customfield_1: buildJiraCreateTextAdf('Open the app\nClick Save'),
    environment: '*prod*'
  }
): Promise<Record<string, unknown>> {
  getClients.mockResolvedValue([{ site: { authType, siteUrl: 'https://jira.example.com' } }])
  jiraRequest.mockResolvedValue({ id: '1', key: 'A-1', self: '' })
  await createIssue({
    projectId: '10',
    issueTypeId: '1',
    title: 'Crash',
    customFields
  })
  return JSON.parse(jiraRequest.mock.lastCall?.[2].body).fields
}

it('sends paragraph fields to Jira Server and Data Center as plain text', async () => {
  expect(await createdFields('server')).toMatchObject({
    customfield_1: 'Open the app\nClick Save',
    environment: '*prod*'
  })
})

it('sends paragraph fields to Jira Cloud as documents', async () => {
  expect(await createdFields('cloud')).toMatchObject({
    customfield_1: { type: 'doc', content: [{ type: 'paragraph' }, { type: 'paragraph' }] },
    environment: { type: 'doc', content: [{ content: [{ type: 'text', text: '*prod*' }] }] }
  })
})

it('keeps line breaks and list items of a paragraph field apart on Jira Server', async () => {
  const text = (value: string) => ({ type: 'text', text: value })
  const fields = await createdFields('server', {
    customfield_1: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [text('Open'), { type: 'hardBreak' }, text('Save')] },
        { type: 'paragraph', content: [text('cc '), { type: 'mention', attrs: { text: '@Ann' } }] },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [text('one')] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [text('two')] }] }
          ]
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              content: [text('Call '), { type: 'mention', attrs: { text: '@Ann' } }]
            }
          ]
        }
      ]
    }
  })
  expect(fields.customfield_1).toBe('Open\nSave\ncc @Ann\none\ntwo\nCall @Ann')
})

it('keeps the text of mentions, emoji and links in a paragraph field on Jira Server', async () => {
  const fields = await createdFields('server', {
    customfield_1: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Ask ' },
            { type: 'mention', attrs: { id: 'alice', text: '@Alice' } },
            { type: 'text', text: ' ' },
            { type: 'emoji', attrs: { shortName: ':tada:' } },
            { type: 'text', text: ' ' },
            { type: 'inlineCard', attrs: { url: 'https://example.com/a' } }
          ]
        }
      ]
    }
  })
  expect(fields.customfield_1).toBe('Ask @Alice :tada: https://example.com/a')
})

it('keeps the text of date nodes in a paragraph field on Jira Server', async () => {
  const fields = await createdFields('server', {
    customfield_1: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Due ' },
            { type: 'date', attrs: { timestamp: '0' } },
            { type: 'text', text: ' tomorrow' }
          ]
        }
      ]
    }
  })
  expect(fields.customfield_1).toBe('Due 1970-01-01 tomorrow')
})
