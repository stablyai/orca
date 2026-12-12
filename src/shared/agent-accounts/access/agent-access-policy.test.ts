import { describe, expect, it } from 'vitest'
import {
  agentAccessDenial,
  AgentAccessPolicySchema,
  replaceAgentAccessPolicy
} from './agent-access-policy'

describe('project agent access boundary', () => {
  const policy = {
    projects: {
      alpha: { agents: { claude: { accountIds: ['shared', 'alpha-only'] } } },
      beta: { agents: { claude: { accountIds: ['shared'] }, codex: {} } },
      disabled: { agents: {} }
    },
    accounts: { claude: { shared: ['alpha', 'beta'], 'alpha-only': ['alpha'] } }
  }

  it('applies independent project and account restrictions with no privileged project names', () => {
    for (const projectId of ['alpha', 'beta']) {
      expect(
        agentAccessDenial({ policy, projectIds: [projectId], agent: 'claude', accountId: 'shared' })
      ).toBeNull()
    }
    for (const projectId of ['gamma', 'delta', 'epsilon', 'zeta']) {
      expect(
        agentAccessDenial({ policy, projectIds: [projectId], agent: 'claude', accountId: 'shared' })
      ).toBe('This agent account is restricted to other projects.')
    }
    expect(
      agentAccessDenial({ policy, projectIds: ['beta'], agent: 'claude', accountId: 'alpha-only' })
    ).toBe('This agent account is not allowed in this project.')
    expect(agentAccessDenial({ policy, projectIds: ['alpha'], agent: 'codex' })).toBe(
      'codex is not allowed in this project.'
    )
    expect(agentAccessDenial({ policy, projectIds: ['beta'], agent: 'codex' })).toBeNull()
    expect(agentAccessDenial({ policy, projectIds: ['disabled'], agent: 'claude' })).toBe(
      'claude is not allowed in this project.'
    )
  })

  it('cannot bypass a restriction through unknown scope, unknown identity, aliases or child projects', () => {
    expect(
      agentAccessDenial({ policy, projectIds: [], agent: 'claude', accountId: 'shared' })
    ).toBe('This agent account is restricted to other projects.')
    expect(agentAccessDenial({ policy, projectIds: ['alpha'], agent: 'claude' })).toBe(
      'The agent account could not be verified for this project.'
    )
    expect(
      agentAccessDenial({
        policy,
        projectIds: ['gamma'],
        agent: 'claude-agent-teams',
        accountId: 'shared'
      })
    ).toBe('This agent account is restricted to other projects.')
    expect(
      agentAccessDenial({
        policy,
        projectIds: ['alpha', 'disabled'],
        agent: 'claude',
        accountId: 'shared'
      })
    ).toBe('claude is not allowed in this project.')
    expect(
      AgentAccessPolicySchema.safeParse({ projects: {}, accounts: { claude: { shared: '*' } } })
        .success
    ).toBe(false)
  })
})

it('refuses a stale replacement instead of losing another editor’s restrictions', () => {
  const baseline = { projects: {}, accounts: {} }
  const first = replaceAgentAccessPolicy(baseline, {
    ...baseline,
    projects: { alpha: { agents: {} } }
  })
  expect(first).toEqual({ revision: 1, projects: { alpha: { agents: {} } }, accounts: {} })
  expect(() =>
    replaceAgentAccessPolicy(first, { ...baseline, projects: { beta: { agents: {} } } })
  ).toThrow('policy changed')
  expect(first.projects.alpha).toEqual({ agents: {} })
  expect(
    replaceAgentAccessPolicy(first, {
      ...first,
      projects: { ...first.projects, beta: { agents: {} } }
    }).revision
  ).toBe(2)
})
