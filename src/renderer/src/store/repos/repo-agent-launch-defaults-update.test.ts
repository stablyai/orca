import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { apply, hostDropped, sanitize } from './repo-agent-launch-defaults-update'

const DEFAULTS: Repo['agentLaunchDefaults'] = { defaultTuiAgent: 'codex' }
const repo: Repo = {
  id: 'r',
  path: '/r',
  displayName: 'Repo',
  badgeColor: '#000',
  addedAt: 0,
  agentLaunchDefaults: DEFAULTS
}

describe('project agent defaults update', () => {
  it('sends empty defaults as null so the host and the store both clear', () => {
    expect(sanitize({})).toBeNull()
    expect(apply(repo, sanitize({}))).not.toHaveProperty('agentLaunchDefaults')
  })

  it('keeps stored defaults when the update leaves them unset', () => {
    expect(sanitize(undefined)).toBeUndefined()
    expect(apply(repo, undefined)).toBe(repo)
  })

  it('stores normalized nonempty defaults', () => {
    expect(sanitize(DEFAULTS)).toEqual(DEFAULTS)
    expect(
      apply({ ...repo, agentLaunchDefaults: undefined }, DEFAULTS).agentLaunchDefaults
    ).toEqual(DEFAULTS)
  })

  it('reports a host that dropped the field', () => {
    expect(hostDropped(DEFAULTS, { ...repo, agentLaunchDefaults: undefined })).toBe(true)
    expect(hostDropped(DEFAULTS, repo)).toBe(false)
    expect(hostDropped(null, { ...repo, agentLaunchDefaults: undefined })).toBe(false)
    expect(hostDropped(undefined, { ...repo, agentLaunchDefaults: undefined })).toBe(false)
  })
})
