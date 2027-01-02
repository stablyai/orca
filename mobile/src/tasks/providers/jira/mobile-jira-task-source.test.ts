import { expect, it, vi } from 'vitest'
import * as rpc from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { taskJiraStatusStorage } from '../../screen-state/task-query-storage'
import { usableJiraSite } from './jira-mobile-connection'
import { fetchJiraIssueDetail } from './mobile-jira-task-source'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

it('says an issue no Jira site returns was not found, not that the reply was unreadable', async () => {
  const client = rpc.createFakeRpcClient()
  client.sendRequest = async (method) => rpc.rpcSuccess('1', method === 'jira.getIssue' ? null : [])
  await expect(fetchJiraIssueDetail(client, { key: 'DEMO-404' })).rejects.toThrow(
    'Details not found'
  )
})

it('reads past a site kept from an earlier launch without its email', () => {
  const kept = { id: 'b', siteUrl: 'https://b.atlassian.net', displayName: 'b' }
  const site = { ...kept, id: 'c', siteUrl: 'https://c.atlassian.net', email: 'c@acme.com' }
  const connection = taskJiraStatusStorage.persist!.dataSchema.parse({
    connected: true,
    sites: [kept, site],
    selection: 'b',
    credentialError: null
  })
  expect(usableJiraSite(connection, { siteUrl: 'c.atlassian.net', email: 'C@acme.com' })?.id).toBe(
    'c'
  )
})
