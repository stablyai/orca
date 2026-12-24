import { defineFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '../../store'
import {
  localTodayAsUtcMidnightMs,
  ROADMAP_DAY_MS
} from '../../../../shared/github/projects/project-roadmap-timeline'
import { githubProjectIdentityKey } from '../../../../shared/github/projects/project-identity'
import { projectRelationsTableFixture } from '../../../../shared/github/projects/project-relations.test-fixture'
import type { GitHubProjectViewSummary } from '../../../../shared/github/projects/project-types'
import ProjectViewWrapper from '../github-project/ProjectViewWrapper'

const views: GitHubProjectViewSummary[] = [
  { id: 'view-1', number: 1, name: 'All items', layout: 'TABLE_LAYOUT' },
  { id: 'view-2', number: 2, name: 'Roadmap', layout: 'ROADMAP_LAYOUT' }
]
const repo = {
  id: 'repo',
  displayName: 'acme/repo',
  path: '/sample/repo',
  addedAt: 0,
  badgeColor: ''
}
const selectedRepoIds = new Set([repo.id])
const monday = Date.UTC(2026, 11, 21)
const items: [string, number, number][] = [
  ['Review release checklist', 0, 2],
  ['Publish migration guide', 1, 1],
  ['Test desktop builds', 2, 4],
  ['Release notes', 2, 2],
  ['Check links', 2, 2],
  ['Verify keyboard navigation and screen reader labels', 2, 2],
  ['Update screenshots', 2, 2],
  ['Release candidate', 4, 4],
  ['Monitor rollout', 5, 8],
  ['Plan release', -9, -6],
  ['Triage feedback', 10, 11]
]
function date(offset: number): string {
  return new Date(monday + offset * ROADMAP_DAY_MS).toISOString().slice(0, 10)
}

async function waitFor(frame: HTMLElement, selector: string): Promise<HTMLElement> {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const element = frame.querySelector<HTMLElement>(selector)
    if (element) {
      return element
    }
    await new Promise(requestAnimationFrame)
  }
  throw new Error(`Calendar fixture did not render ${selector}`)
}

export const calendar = defineFixture({
  setup() {
    const table = projectRelationsTableFixture()
    const sample = table.rows[0]
    table.selectedView.fields = [
      { kind: 'field', id: 'title', name: 'Title', dataType: 'TITLE' },
      { kind: 'field', id: 'start', name: 'Start', dataType: 'DATE' },
      { kind: 'field', id: 'due', name: 'Due', dataType: 'DATE' }
    ]
    table.selectedView.groupByFields = []
    table.selectedView.sortByFields = []
    table.rows = items.map(([title, start, end], position) => ({
      ...sample,
      id: `item-${position}`,
      position,
      content: {
        ...sample.content,
        number: position + 1,
        title,
        url: `https://github.com/acme/repo/issues/${position + 1}`
      },
      fieldValuesByFieldId: {
        start: { kind: 'date', fieldId: 'start', date: date(start) },
        due: { kind: 'date', fieldId: 'due', date: date(end) }
      }
    }))
    table.totalCount = table.rows.length
    useAppStore.setState((state) => ({
      repos: [repo],
      settings: {
        ...state.settings!,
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
        useAppStore.setState((s) => ({ settings: { ...s.settings!, ...updates } }))
      }
    }))
    window.api.gh.repoSlug = async () => ({ owner: 'acme', repo: 'repo' })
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
      <div className="mt-3 flex min-h-0 max-h-full min-w-0 flex-col overflow-hidden rounded-md border border-border/50 bg-muted/50 shadow-sm">
        <ProjectViewWrapper selectedRepoIds={selectedRepoIds} sourceHostId="local" />
      </div>
    </div>
  ),
  async interact(frame) {
    const tab = await waitFor(frame, '[data-project-calendar-tab]')
    tab.click()
    const jump = await waitFor(frame, '[data-calendar-jump]')
    jump.click()
    const today = new Date(localTodayAsUtcMidnightMs())
    const delta = (2026 - today.getUTCFullYear()) * 12 + 11 - today.getUTCMonth()
    const picker = await waitFor(document.body, '[data-slot="month-calendar"]')
    for (let i = 0; i < Math.abs(delta); i++) {
      const key = delta < 0 ? 'PageUp' : 'PageDown'
      const focusedDay = await waitFor(picker, '[data-day][tabindex="0"]')
      focusedDay.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      await new Promise(requestAnimationFrame)
    }
    const target = await waitFor(picker, '[data-day="2026-11-24"]')
    target.click()
    await waitFor(frame, `[data-calendar-mode="month"] [data-calendar-day="${monday}"]`)
    await waitFor(frame, '[data-calendar-item="item-0"]')
  }
})

export const calendarWeek = defineFixture({
  ...calendar,
  async interact(frame) {
    await calendar.interact?.(frame)
    const week = await waitFor(frame, '[data-calendar-view="week"]')
    week.click()
    await waitFor(frame, '[data-calendar-mode="week"] [data-calendar-item="item-2"]')
  }
})
