import { describe, expect, it } from 'vitest'
import { withSkillDisabled } from './ProjectSkillsSection'

describe('Project › Skills overrides', () => {
  it('turns a skill off with true and back on by dropping the override', () => {
    expect(withSkillDisabled(undefined, 'deploy', true)).toEqual({ deploy: true })
    const off = { deploy: true, review: true }
    expect(withSkillDisabled(off, 'deploy', false)).toEqual({ review: true })
    // The project's other overrides are kept, and the input isn't changed.
    expect(off).toEqual({ deploy: true, review: true })
  })
})
