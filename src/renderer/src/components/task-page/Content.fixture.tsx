import { defineFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '../../store'
import { localTodayAsUtcMidnightMs } from '../../../../shared/github/projects/project-roadmap-timeline'
import { githubProjectIdentityKey } from '../../../../shared/github/projects/project-identity'
import { projectRelationsTableFixture } from '../../../../shared/github/projects/project-relations.test-fixture'
import type { GitHubProjectViewSummary } from '../../../../shared/github/projects/project-types'
import ProjectViewWrapper from '../github-project/ProjectViewWrapper'

const table = projectRelationsTableFixture()
const views: GitHubProjectViewSummary[] = [
  'Today',
  'Tomorrow',
  'Upcoming',
  'Overdue',
  'Done',
  'All',
  'Roadmap'
].map((name, i) => ({
  id: `view-${i + 1}`,
  number: i + 1,
  name,
  layout: name === 'Roadmap' ? 'ROADMAP_LAYOUT' : 'TABLE_LAYOUT'
}))
const date = new Date(localTodayAsUtcMidnightMs()).toISOString().slice(0, 10)
table.selectedView.fields = [
  { kind: 'field', id: 'title', name: 'Title', dataType: 'TITLE' },
  { kind: 'field', id: 'planned', name: 'Planned', dataType: 'DATE' }
]
table.selectedView.groupByFields = []
for (const row of table.rows) {
  row.itemType = 'DRAFT_ISSUE'
  row.content.repository = null
  row.content.number = null
  row.fieldValuesByFieldId.planned = { kind: 'date', fieldId: 'planned', date }
}
const selectedRepoIds = new Set<string>()

export const calendar = defineFixture({
  setup() {
    const settings = useAppStore.getState().settings!
    useAppStore.setState({
      settings: {
        ...settings,
        uiLanguage: 'en',
        githubProjects: {
          activeProject: table.project,
          pinned: [],
          recent: [],
          lastViewByProject: {
            [githubProjectIdentityKey(table.project)]: { viewId: table.selectedView.id }
          }
        }
      },
      updateSettings: async (updates) => {
        useAppStore.setState((state) => ({ settings: { ...state.settings!, ...updates } }))
      }
    })
    window.api.gh.listProjectViews = async () => ({ ok: true, views })
    window.api.gh.getProjectViewTable = async ({ viewId }) => ({
      ok: true,
      data: {
        ...table,
        selectedView: { ...table.selectedView, ...views.find((v) => v.id === viewId) }
      }
    })
  },
  render: () => (
    <div className="flex h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] flex-col">
      <div className="text-xs text-muted-foreground">
        Tasks / Projects · Repository fixture · Sample data only
      </div>
      <div className="mt-3 flex min-h-0 min-w-0 max-h-full flex-col overflow-hidden rounded-md border border-border/50 bg-muted/50 shadow-sm">
        <ProjectViewWrapper selectedRepoIds={selectedRepoIds} sourceHostId="local" />
      </div>
    </div>
  ),
  interact(frame) {
    frame.querySelector<HTMLButtonElement>('.project-view-tab-strip button[aria-pressed]')?.click()
  }
})
