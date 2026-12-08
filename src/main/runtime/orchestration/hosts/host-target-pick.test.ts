import { describe, expect, it } from 'vitest'
import { targetNeeds } from './host-target-pick'

describe('targetNeeds', () => {
  it('asks a resume for the needs recorded at the start, not the weight default', () => {
    // A worker started with no --weight is an agent run (1.5 GiB), recorded with weight heavy.
    const agent = targetNeeds({ needs: 'resume', weight: 'heavy', profile: 'agent' })
    expect(agent).toEqual({ profile: 'agent', ramMib: 1536, diskMib: 1024, cpu: 1 })
    expect(targetNeeds({ needs: 'resume', weight: 'heavy' }).ramMib).toBe(4096)
    const custom = targetNeeds({ needs: 'resume', weight: 'light', ramMib: 700, diskMib: 300 })
    expect(custom).toMatchObject({ profile: 'custom', ramMib: 700, diskMib: 300 })
  })
})
