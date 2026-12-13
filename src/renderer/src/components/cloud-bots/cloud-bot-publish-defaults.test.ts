import { describe, expect, it } from 'vitest'
import { DEFAULT_PUBLISH_DRAFT, publishPolicyInput } from './cloud-bot-publish-policy'

describe('New bot publish defaults', () => {
  it('start with merging fully off, so Test setup never needs the merge rules', () => {
    expect(publishPolicyInput(DEFAULT_PUBLISH_DRAFT, 'main').merge).toEqual({
      standing: 'off',
      bases: [],
      method: 'squash',
      allowChatIntents: false
    })
  })
})
