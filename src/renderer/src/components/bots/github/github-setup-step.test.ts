import { describe, expect, it } from 'vitest'
import { ConnectorGitHubState } from '../../../../../shared/connector-bot-github-contract'

const BASE_STATE = {
  installUrl: 'https://connector.example.com/github/install',
  account: { userId: '701', login: 'alex-dev' },
  installations: [],
  defaultBotId: null
}

describe('ConnectorGitHubState ipAllowListBlocked', () => {
  it('reads boolean true, defaults absent field to undefined, and ignores non-boolean values', () => {
    expect(
      ConnectorGitHubState.parse({ ...BASE_STATE, ipAllowListBlocked: true }).ipAllowListBlocked
    ).toBe(true)
    expect(ConnectorGitHubState.parse(BASE_STATE).ipAllowListBlocked).toBeUndefined()
    expect(
      ConnectorGitHubState.parse({ ...BASE_STATE, ipAllowListBlocked: 'yes' }).ipAllowListBlocked
    ).toBeUndefined()
  })
})
