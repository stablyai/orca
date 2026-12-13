import { describe, expect, it } from 'vitest'
import { makeAutomation, makeAutomationListRow, makeRun } from '../automations-page-fixtures'
import {
  buildAutomationRunsDashboardEntries,
  filterAutomationRunsDashboardEntries,
  projectAutomationRunsDashboardRun
} from './automation-runs-dashboard-model'

function filter(names: string[], query: string): string[] {
  const rows = names.map((name, index) =>
    makeAutomationListRow({ automation: makeAutomation({ id: `a-${index}`, name }) })
  )
  const entries = buildAutomationRunsDashboardEntries(
    rows,
    new Map(
      rows.map((row, index) => [
        row.key,
        [
          projectAutomationRunsDashboardRun(
            makeRun({ id: `run-${index}`, title: `${row.automation.name} run` })
          )
        ]
      ])
    )
  )
  return filterAutomationRunsDashboardEntries({ entries, status: 'all', query, hostKeys: [] }).map(
    (entry) => entry.row.automation.name
  )
}

describe('filterAutomationRunsDashboardEntries', () => {
  it('finds a run name stored decomposed (NFD) from a composed query', () => {
    const name = 'Café nightly'.normalize('NFD')
    expect(filter([name], 'Café')).toEqual([name])
  })

  it('finds a composed run name from a decomposed query', () => {
    expect(filter(['Café nightly'], 'Café'.normalize('NFD'))).toEqual(['Café nightly'])
  })

  it('keeps plain ASCII matching and drops non-matches', () => {
    expect(filter(['Release triage', 'Café nightly'], 'RELEASE')).toEqual(['Release triage'])
    expect(filter(['Release triage'], 'nobody')).toEqual([])
  })
})
