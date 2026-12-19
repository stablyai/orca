// The Projects filter lists one row per sidebar project, not per host registration.
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  buildProjectGroupingIndex,
  type ProjectSectionModel
} from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import {
  buildProjectFilterEntries,
  projectFilterEntrySelection,
  type ProjectFilterEntry
} from '../../../../../../shared/sidebar-list/sections/project-filter-entries'
import { SidebarProjectFilterPanel } from './SidebarProjectFilterPanel'

const repo = (id: string, displayName: string, connectionId?: string): Repo => ({
  id,
  path: `/work/${id}`,
  displayName,
  badgeColor: '#3b82f6',
  addedAt: 0,
  connectionId
})

const MODEL: ProjectSectionModel = {
  projects: [{ id: 'p-orca', displayName: 'orca' }],
  projectHostSetups: [
    {
      id: 'setup-local',
      projectId: 'p-orca',
      hostId: 'local',
      repoId: 'orca-local',
      path: '/work/orca',
      displayName: 'orca',
      setupMethod: 'cloned'
    },
    {
      id: 'setup-devbox',
      projectId: 'p-orca',
      hostId: 'ssh:devbox',
      repoId: 'orca-devbox',
      path: '/srv/orca',
      displayName: 'orca',
      setupMethod: 'cloned',
      connectionId: 'devbox'
    }
  ]
}

const PROJECT_INDEX = buildProjectGroupingIndex(MODEL)
const ENTRIES = buildProjectFilterEntries(
  [repo('orca-local', 'orca'), repo('orca-devbox', 'orca', 'devbox'), repo('notes', 'notes')],
  PROJECT_INDEX
)
const REMOTE_INDEX = buildProjectGroupingIndex({
  projects: MODEL.projects,
  projectHostSetups: [
    { ...MODEL.projectHostSetups[0], repoId: 'orca-a', hostId: 'ssh:a', connectionId: 'a' },
    { ...MODEL.projectHostSetups[1], repoId: 'orca-b', hostId: 'ssh:b', connectionId: 'b' }
  ]
})
const ALL_REMOTE = buildProjectFilterEntries(
  [repo('orca-a', 'orca', 'a'), repo('orca-b', 'orca', 'b')],
  REMOTE_INDEX
)

function Panel({
  entries,
  selectedIds
}: {
  entries: readonly ProjectFilterEntry[]
  selectedIds: readonly string[]
}): React.JSX.Element {
  const selected = new Set(selectedIds)
  const selectedEntries = entries.filter(
    (entry) => projectFilterEntrySelection(entry, selected).selected > 0
  )
  const availableEntries = entries.filter((entry) => {
    const selection = projectFilterEntrySelection(entry, selected)
    return selection.selected < entry.repoIds.length
  })
  return (
    <div className="w-64 p-2">
      <SidebarProjectFilterPanel
        availableEntries={availableEntries}
        selectedEntries={selectedEntries}
        selectedRepoIds={selected}
        hasRepoFilter={selectedEntries.length > 0}
        onSelectEntry={() => {}}
        onRemoveEntry={() => {}}
      />
    </div>
  )
}

export const mergedHosts = defineFixture({
  width: 320,
  render: () => <Panel entries={ENTRIES} selectedIds={[]} />
})

export const mergedHostsSelected = defineFixture({
  width: 320,
  render: () => <Panel entries={ENTRIES} selectedIds={['orca-local', 'orca-devbox']} />
})

// A filter saved per host: the pill says the project is only partly selected.
export const partialHostSelection = defineFixture({
  width: 320,
  render: () => <Panel entries={ENTRIES} selectedIds={['orca-local']} />
})

export const allRemoteProject = defineFixture({
  width: 320,
  render: () => <Panel entries={ALL_REMOTE} selectedIds={[]} />
})
