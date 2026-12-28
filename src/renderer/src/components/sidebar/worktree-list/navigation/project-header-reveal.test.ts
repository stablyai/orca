import { projectPlacements } from '#shared/sidebar-list/sections/project-placement'
import { it, expect } from 'vitest'
import { matchesProjectHeaderKey } from './render-row-lookup'

it.each(['repo:api', 'project:api', 'project:api::setup:build'])(
  'matches visible placements of %s without matching a different project',
  (key) => {
    const local = { id: 'api', displayName: 'API', path: '/api', addedAt: 1, badgeColor: '#fff' }
    const remote = { ...local, executionHostId: 'runtime:lab' as const, projectGroupId: 'group' }
    const placements = projectPlacements([local, remote], new Map([['api', local]]), () => local)
    if (!placements) {
      throw new Error('Expected separate headers')
    }
    const split = placements.sectionKey(key, remote)
    expect(split).not.toBe(key)
    expect(matchesProjectHeaderKey(split, key)).toBe(true)
    expect(matchesProjectHeaderKey(key, key)).toBe(true)
    expect(matchesProjectHeaderKey(split, `${key}::placement:["api","other"]`)).toBe(false)
    expect(matchesProjectHeaderKey(`${key}2::placement:["api","group"]`, key)).toBe(false)
  }
)
