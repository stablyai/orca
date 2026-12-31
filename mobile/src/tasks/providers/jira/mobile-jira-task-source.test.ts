import { expect, it, vi } from 'vitest'
import * as rpc from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { fetchJiraIssueDetail } from './mobile-jira-task-source'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

it('says an issue no Jira site returns was not found, not that the reply was unreadable', async () => {
  const client = rpc.createFakeRpcClient()
  client.sendRequest = async (method) => rpc.rpcSuccess('1', method === 'jira.getIssue' ? null : [])
  await expect(fetchJiraIssueDetail(client, { key: 'DEMO-404' })).rejects.toThrow(
    'Details not found'
  )
})
