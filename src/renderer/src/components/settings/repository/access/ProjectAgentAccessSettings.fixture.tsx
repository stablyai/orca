import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useState } from 'react'
import type { AgentAccessPolicy } from '../../../../../../shared/agent-accounts/access/agent-access-policy'
import { ProjectAgentAccessSettings } from './ProjectAgentAccessSettings'

function AccessFixture({ restricted }: { restricted: boolean }): React.JSX.Element {
  const [policy, setPolicy] = useState<AgentAccessPolicy>(
    restricted
      ? {
          projects: { studio: { agents: { claude: { accountIds: ['team'] }, codex: {} } } },
          accounts: { claude: { team: ['studio', 'portal', 'mobile'] } }
        }
      : { projects: {}, accounts: {} }
  )
  return (
    <ProjectAgentAccessSettings
      projectId="studio"
      disabled={false}
      onChange={setPolicy}
      projects={[
        { id: 'studio', label: 'Studio' },
        { id: 'research', label: 'Research' },
        { id: 'portal', label: 'Customer portal' },
        { id: 'tools', label: 'Internal tools' },
        { id: 'docs', label: 'Documentation' },
        { id: 'mobile', label: 'Mobile app' }
      ]}
      agents={[
        {
          id: 'claude',
          label: 'Claude',
          accounts: [
            { id: 'team', email: 'developer@example.com', organization: 'Studio team' },
            {
              id: 'research-login',
              email: 'researcher@example.org',
              organization: 'Research group'
            }
          ]
        },
        {
          id: 'codex',
          label: 'Codex',
          accounts: [{ id: 'code-login', email: 'engineer@example.net' }]
        },
        { id: 'gemini', label: 'Gemini' },
        { id: 'antigravity', label: 'Antigravity' }
      ]}
      policy={policy}
    />
  )
}

export const multipleProjects = defineFixture({
  width: 680,
  render: () => <AccessFixture restricted />
})

export const unrestricted = defineFixture({
  width: 680,
  render: () => <AccessFixture restricted={false} />
})

function RemovedAccountFixture(): React.JSX.Element {
  const [policy, setPolicy] = useState<AgentAccessPolicy>({
    projects: {},
    accounts: { claude: { 'former-team': ['studio'] }, codex: { 'former-team': [] } }
  })
  return (
    <ProjectAgentAccessSettings
      projectId="studio"
      projects={[{ id: 'studio', label: 'Studio' }]}
      agents={[
        { id: 'claude', label: 'Claude', accounts: [] },
        { id: 'codex', label: 'Codex', accounts: [] }
      ]}
      policy={policy}
      onChange={setPolicy}
    />
  )
}

export const removedAccounts = defineFixture({
  width: 380,
  render: () => <RemovedAccountFixture />
})
