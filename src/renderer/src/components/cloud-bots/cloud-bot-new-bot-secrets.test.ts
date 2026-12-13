import { describe, expect, it } from 'vitest'
import {
  createGrants,
  environmentPickable,
  newBotSecrets,
  requiredSecretNames
} from './cloud-bot-new-bot-secrets'
import { cloudBotPolicyInput } from './use-cloud-bot-new-bot-form'
import { DEFAULT_PUBLISH_DRAFT } from './cloud-bot-publish-policy'
import { cloudBotGrantRows } from './CloudBotProjectSecretsGroup'

const secretEnv = {
  environmentId: 'env_sec',
  name: 'payments',
  activeBuildId: 'bld_1',
  machineSize: 'standard' as const,
  hasSecrets: true,
  secretNames: ['DB_URL', 'NPM_TOKEN']
}

describe('new bot on a build with secrets', () => {
  it('needs every build-stage name granted, and only where the server takes grants', () => {
    expect(requiredSecretNames(secretEnv)).toEqual(['DB_URL', 'NPM_TOKEN'])
    expect(requiredSecretNames({ hasSecrets: false, secretNames: ['X'] })).toEqual([])
    expect(environmentPickable(secretEnv, false)).toBe(false)
    expect(environmentPickable(secretEnv, true)).toBe(true)
    expect(environmentPickable({ hasSecrets: false }, false)).toBe(true)
    expect(newBotSecrets(secretEnv, ['NPM_TOKEN'], true).missing).toEqual(['DB_URL'])
    expect(newBotSecrets(secretEnv, ['NPM_TOKEN', 'DB_URL'], true).missing).toEqual([])
    expect(newBotSecrets(null, [], true)).toEqual({ grantsUsable: true, required: [], missing: [] })
  })

  it('sends the grants in the create policy, never to a server that can’t take them', () => {
    expect(createGrants(['A', 'A'], true)).toEqual(['A'])
    expect(createGrants([], true)).toBeUndefined()
    expect(createGrants(['A'], false)).toBeUndefined()
    const form = {
      repo: {
        githubRepoId: 4242,
        fullName: 'acme/payments',
        installationId: 77,
        defaultBranch: 'main',
        environments: [secretEnv]
      },
      environment: secretEnv,
      values: {
        repoId: 4242,
        baseBranch: 'main',
        environmentId: 'env_sec',
        consented: true,
        publish: DEFAULT_PUBLISH_DRAFT,
        secretGrants: ['NPM_TOKEN', 'DB_URL'],
        extraRepoIds: []
      }
    }
    const usable = cloudBotPolicyInput(
      { ...form, secrets: newBotSecrets(secretEnv, form.values.secretGrants, true) },
      'Fix it'
    )
    expect(usable?.environment.secretGrants).toEqual(['NPM_TOKEN', 'DB_URL'])
    const legacy = cloudBotPolicyInput(
      { ...form, secrets: newBotSecrets(secretEnv, form.values.secretGrants, false) },
      'Fix it'
    )
    expect(legacy?.environment).not.toHaveProperty('secretGrants')
  })

  it('lists required names the linked project does not declare as build-stage rows', () => {
    const rows = cloudBotGrantRows(
      [{ name: 'API_KEY', stage: 'runtime' }, { name: 'NPM_TOKEN' }],
      [],
      ['NPM_TOKEN', 'DB_URL']
    )
    expect(rows).toEqual([
      { name: 'API_KEY', buildStage: false },
      { name: 'NPM_TOKEN', buildStage: true },
      { name: 'DB_URL', buildStage: true }
    ])
  })
})
