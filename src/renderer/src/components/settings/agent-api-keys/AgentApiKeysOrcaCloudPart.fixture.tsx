// Settings › Agent API keys › Orca Cloud: your agent keys and your team's, signed in as a team admin.
// settings/agent-api-keys/AgentApiKeysOrcaCloudPart:<state>.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsGroupHeader } from '../section-layout/SettingsGroup'
import { FIXTURE_NAMES, fixtureCloudSecretsApi } from '../cloud-secrets/cloud-secrets-fixture-data'
import { AgentApiKeysCloudScopeList } from './AgentApiKeysOrcaCloudPart'

const people = { viewerUserId: 'u_me', nameFor: (userId: string) => FIXTURE_NAMES[userId] ?? null }
const noop = (): void => {}

export const signedInAdmin = defineFixture({
  width: 784,
  render: () => {
    const api = fixtureCloudSecretsApi({})
    return (
      <div className="space-y-8 bg-background px-8 py-6">
        <SettingsGroupHeader
          title="Orca Cloud"
          description="Keys Orca Cloud gives agents in cloud workspaces, routines and bots. Write-only: you won’t see a value again after saving."
        />
        <AgentApiKeysCloudScopeList
          api={api}
          scope="personal"
          canWrite
          people={people}
          onSetUpAgent={noop}
        />
        <AgentApiKeysCloudScopeList
          api={api}
          scope="org"
          canWrite
          people={people}
          onSetUpAgent={noop}
        />
      </div>
    )
  }
})
