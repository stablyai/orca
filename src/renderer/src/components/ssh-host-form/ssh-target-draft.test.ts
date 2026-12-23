import { describe, expect, it } from 'vitest'
import { EMPTY_FORM, getSshTargetDraftConnectionFields } from './ssh-target-draft'

describe('getSshTargetDraftConnectionFields', () => {
  it.each(['2e3', '2000.5'])('rejects the partially numeric port %j', (port) => {
    expect(
      getSshTargetDraftConnectionFields({ ...EMPTY_FORM, host: 'example.test', port }).port
    ).toBeNaN()
  })
})
