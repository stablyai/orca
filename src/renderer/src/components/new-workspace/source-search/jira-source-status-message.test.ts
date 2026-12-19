import { describe, expect, it } from 'vitest'
import { getJiraSourceStatusMessage } from './jira-source-status-message'
import type { JiraUrlSourceState } from './use-jira-url-source'

const disconnected: JiraUrlSourceState = {
  intent: true,
  loading: false,
  issue: null,
  boundSourceContext: null,
  accountChoices: [],
  errorKind: 'disconnected',
  selectAccount: () => {},
  retry: () => {}
}

describe('the Jira disconnected status', () => {
  it('names the machine whose Quibo connects Jira for a relayed WSL host', () => {
    expect(getJiraSourceStatusMessage(disconnected, undefined, 'Windows PC')).toBe(
      'Connect Jira for this project’s WSL host in Quibo on Windows PC to link this issue'
    )
  })

  it('points to Settings for any other host, as before', () => {
    expect(getJiraSourceStatusMessage(disconnected)).toBe(
      'Connect Jira in Settings to link this issue'
    )
  })
})
