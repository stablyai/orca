import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  addSidebarProjectFilterOption,
  buildSidebarProjectFilterOptions,
  isSidebarProjectFilterOptionSelected,
  removeSidebarProjectFilterOption
} from './sidebar-project-filter-options'

function repo(id: string, path: string, canonicalKey?: string): Repo {
  return {
    id,
    path,
    displayName: path.split('/').at(-1) ?? id,
    badgeColor: '#000',
    addedAt: 0,
    ...(canonicalKey
      ? { gitRemoteIdentity: { canonicalKey, remoteName: 'origin', remoteUrl: canonicalKey } }
      : {}),
    ...(id.startsWith('devbox') ? { executionHostId: 'runtime:devbox' as const } : {})
  }
}

describe('sidebar project filter options', () => {
  const macAgent = repo('mac-agent', '/Users/me/code/personal-agent', 'example.com/acme/agent')
  const devboxAgent = repo(
    'devbox-agent',
    '/home/dev/code/personal-agent',
    'example.com/acme/agent'
  )
  const macNotes = repo('mac-notes', '/Users/me/notes')
  const devboxNotes = repo('devbox-notes', '/home/dev/notes')

  it('collapses one project across hosts and toggles every host folder together', () => {
    const options = buildSidebarProjectFilterOptions([macAgent, devboxAgent, macNotes, devboxNotes])

    // Remote-less folders keep one entry per host; the shared remote becomes one entry.
    expect(options.map((option) => option.sources.map((source) => source.id))).toEqual([
      ['mac-agent', 'devbox-agent'],
      ['mac-notes'],
      ['devbox-notes']
    ])
    const agent = options[0]!

    const selected = addSidebarProjectFilterOption(['mac-notes'], agent)
    expect(selected).toEqual(['mac-notes', 'mac-agent', 'devbox-agent'])
    expect(removeSidebarProjectFilterOption(selected, agent)).toEqual(['mac-notes'])

    // An older persisted filter holding one host's folder still reads as selected and clears fully.
    expect(isSidebarProjectFilterOptionSelected(agent, ['devbox-agent'])).toBe(true)
    expect(removeSidebarProjectFilterOption(['devbox-agent'], agent)).toEqual([])
  })
})
