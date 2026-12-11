import { describe, expect, it } from 'vitest'
import { PolicyInput, type PolicyView } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import { BOT_DETAIL } from './cloud-bots-api-fixtures'
import { cloudBotGrantRows } from './CloudBotProjectSecretsGroup'
import { policyInputFrom } from './cloud-bot-policy-edit'
import { publishDraftOf, publishPolicyInput } from './cloud-bot-publish-policy'

function withGrants(grants?: string[]): PolicyView {
  return {
    ...BOT_DETAIL.policy,
    environment: {
      ...BOT_DETAIL.policy.environment,
      ...(grants ? { secretGrants: grants } : {})
    }
  }
}

function save(view: PolicyView, change?: { secretGrants?: string[] }) {
  const publish = publishPolicyInput(publishDraftOf(view.publish), view.repo.baseBranch)
  return policyInputFrom(view, publish, change)
}

describe('policyInputFrom and secret grants', () => {
  it('leaves the field out of an unrelated save, so the connector keeps the stored grants', () => {
    for (const view of [withGrants(), withGrants(['NPM_TOKEN'])]) {
      const input = save(view)
      expect('secretGrants' in input.environment).toBe(false)
      expect(PolicyInput.safeParse(input).success).toBe(true)
    }
  })

  it('sends the grant switches’ list, and [] when the last one is turned off', () => {
    const view = withGrants(['NPM_TOKEN'])
    expect(
      save(view, { secretGrants: ['NPM_TOKEN', 'DB_URL', 'DB_URL'] }).environment.secretGrants
    ).toEqual(['NPM_TOKEN', 'DB_URL'])
    expect(save(view, { secretGrants: [] }).environment.secretGrants).toEqual([])
  })
})

describe('cloudBotGrantRows', () => {
  it('lists the declared names, marks setup ones, and keeps a granted name no longer declared', () => {
    expect(
      cloudBotGrantRows(
        [
          { name: 'NPM_TOKEN', stage: 'build' },
          { name: 'DB_URL', stage: 'runtime', description: 'Test database' }
        ],
        ['OLD_KEY']
      )
    ).toEqual([
      { name: 'NPM_TOKEN', buildStage: true },
      { name: 'DB_URL', description: 'Test database', buildStage: false },
      { name: 'OLD_KEY', buildStage: false }
    ])
  })
})
