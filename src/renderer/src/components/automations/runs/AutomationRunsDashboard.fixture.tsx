import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RailPage } from '@/components/rail-page/RailPage'
import { RailPageHeader, RailPageRefreshButton } from '@/components/rail-page/RailPageHeader'
import { RailPageNav } from '@/components/rail-page/RailPageToolbar'
import {
  makeAutomation,
  makeAutomationListRow,
  makeRun,
  makeRunUsage
} from '../automations-page-fixtures'
import { AUTOMATIONS_FLUSH_BAND_CLASS } from '../use-automations-list-chrome'
import {
  buildAutomationRunsDashboardEntries,
  DEFAULT_AUTOMATION_RUNS_FILTER,
  getAutomationRunsScope,
  projectAutomationRunsDashboardRun,
  type AutomationRunsDashboardFailure
} from './automation-runs-dashboard-model'
import { AutomationRunsDashboard } from './AutomationRunsDashboard'

const noop = (): void => {}
const NOW = Date.UTC(2026, 10, 28, 12)
const HOUR = 60 * 60 * 1000

const rows = ['Nightly dependency audit', 'Triage new issues', 'Flaky test sweep'].map(
  (name, index) => makeAutomationListRow({ automation: makeAutomation({ id: `a-${index}`, name }) })
)

const entriesOf = (count: number) =>
  buildAutomationRunsDashboardEntries(
    rows,
    new Map(
      rows.map((row, rowIndex) => [
        row.key,
        Array.from({ length: Math.ceil(count / rows.length) }, (_, index) => {
          const at = NOW - (index * rows.length + rowIndex + 1) * HOUR
          return projectAutomationRunsDashboardRun(
            makeRun({
              id: `${row.automation.id}-run-${index}`,
              automationId: row.automation.id,
              title: `${row.automation.name} #${index + 1}`,
              status: index % 7 === 3 ? 'dispatch_failed' : 'completed',
              scheduledFor: at,
              startedAt: at,
              dispatchedAt: at,
              createdAt: at,
              usage:
                index % 3 === 0
                  ? makeRunUsage({ hasUnpricedModels: true })
                  : index % 3 === 1
                    ? makeRunUsage()
                    : null
            })
          )
        })
      ])
    )
  )

const NO_FAILURES: readonly AutomationRunsDashboardFailure[] = []

// The Runs tab as AutomationsPageSurface composes it.
function Page({
  count,
  height,
  failures = NO_FAILURES
}: {
  count: number
  height: number
  failures?: readonly AutomationRunsDashboardFailure[]
}): React.JSX.Element {
  const [filter, setFilter] = useState(DEFAULT_AUTOMATION_RUNS_FILTER)
  return (
    <div style={{ height }}>
      <RailPage>
        <RailPageHeader
          title="Automations"
          count={rows.length}
          className={AUTOMATIONS_FLUSH_BAND_CLASS}
          actions={<RailPageRefreshButton label="Refresh runs" busy={false} onRefresh={noop} />}
        />
        <AutomationRunsDashboard
          tabs={
            <RailPageNav
              label="Automations"
              items={[
                { key: 'automations', label: 'Automations', current: false, onSelect: noop },
                { key: 'runs', label: 'Runs', current: true, onSelect: noop }
              ]}
            />
          }
          notice={null}
          filter={filter}
          onFilterChange={setFilter}
          rows={rows}
          entries={entriesOf(count)}
          failures={failures}
          loading={false}
          hasMore={false}
          onLoadMore={noop}
          now={NOW}
          onOpenRun={noop}
          worktreeForRun={() => null}
        />
      </RailPage>
    </div>
  )
}

const scrollRuns = async (frame: HTMLElement): Promise<void> => {
  frame.querySelector('.rail-page-scroll-region')?.scrollBy(0, 120)
  await new Promise((resolve) => setTimeout(resolve, 100))
}

export const allHistoryUnavailable = defineFixture({
  width: 1100,
  render: () => (
    <Page
      count={0}
      height={560}
      failures={rows.map((row) => ({
        row,
        scope: getAutomationRunsScope(row),
        notice: { message: 'Host is offline', recovery: 'retry', severity: 'failure' }
      }))}
    />
  )
})
export const emptyWide = defineFixture({
  width: 1100,
  render: () => <Page count={0} height={560} />
})
export const manyWide = defineFixture({
  width: 1100,
  render: () => <Page count={30} height={560} />
})
export const manyWideScrolled = defineFixture({
  width: 1100,
  render: () => <Page count={30} height={560} />,
  interact: scrollRuns
})
export const manyNarrowScrolled = defineFixture({
  width: 420,
  render: () => <Page count={30} height={480} />,
  interact: scrollRuns
})
