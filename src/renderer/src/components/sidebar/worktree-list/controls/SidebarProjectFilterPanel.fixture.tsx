import { useMemo, useState } from 'react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { SidebarProjectFilterPanel } from './SidebarProjectFilterPanel'
import {
  buildSidebarProjectFilterOptions,
  isSidebarProjectFilterOptionSelected
} from './sidebar-project-filter-options'

function repo(id: string, path: string, canonicalKey?: string, hostId?: `runtime:${string}`): Repo {
  return {
    id,
    path,
    displayName: path.split('/').at(-1) ?? id,
    badgeColor: '#6366f1',
    addedAt: 0,
    ...(canonicalKey
      ? { gitRemoteIdentity: { canonicalKey, remoteName: 'origin', remoteUrl: canonicalKey } }
      : {}),
    ...(hostId ? { executionHostId: hostId } : {})
  }
}

// One remote project cloned on the Mac and on a devbox, plus remote-less folders on each host.
const REPOS: Repo[] = [
  repo('mac-agent', '/Users/me/code/personal-agent', 'github.com/acme/personal-agent'),
  repo(
    'devbox-agent',
    '/home/dev/code/personal-agent',
    'github.com/acme/personal-agent',
    'runtime:devbox'
  ),
  repo('mac-dashboard', '/Users/me/code/growth-dashboard', 'github.com/acme/growth-dashboard'),
  repo(
    'devbox-dashboard',
    '/home/dev/code/growth-dashboard',
    'github.com/acme/growth-dashboard',
    'runtime:devbox'
  ),
  repo('mac-notes', '/Users/me/notes'),
  repo('devbox-notes', '/home/dev/notes', undefined, 'runtime:devbox')
]

function Panel({ initialFilter }: { initialFilter: string[] }) {
  const [filterRepoIds, setFilterRepoIds] = useState(initialFilter)
  const options = useMemo(() => buildSidebarProjectFilterOptions(REPOS), [])
  const selectedOptions = options.filter((option) =>
    isSidebarProjectFilterOptionSelected(option, filterRepoIds)
  )
  const availableOptions = options.filter((option) => !selectedOptions.includes(option))
  return (
    <div className="w-64 rounded-md border bg-popover p-1">
      <SidebarProjectFilterPanel
        availableOptions={availableOptions}
        selectedOptions={selectedOptions}
        hasRepoFilter={selectedOptions.length > 0}
        filterRepoIds={filterRepoIds}
        setFilterRepoIds={setFilterRepoIds}
      />
      <div data-fixture-filter-ids="" className="px-2 pt-1 text-[10px] text-muted-foreground">
        {filterRepoIds.join(', ') || 'no filter'}
      </div>
    </div>
  )
}

export const crossHostProjects = defineFixture({
  width: 300,
  render: () => <Panel initialFilter={[]} />
})

/** An older persisted filter that holds only the devbox copy still shows the project as selected. */
export const partialSelection = defineFixture({
  width: 300,
  render: () => <Panel initialFilter={['devbox-agent']} />
})
