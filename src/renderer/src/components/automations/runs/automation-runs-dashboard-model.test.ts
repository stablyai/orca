import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { makeAutomationListRow, makeRun } from '../automations-page-fixtures'
import {
  buildAutomationRunsDashboardEntries,
  filterAutomationRunsDashboardEntries,
  getAutomationRunsHostKey,
  projectAutomationRunsDashboardRun,
  type AutomationRunsStatusFilter
} from './automation-runs-dashboard-model'

describe('Automation Runs search', () => {
  const row = makeAutomationListRow()
  const runs = [
    makeRun({ id: 'run-1', runNumber: 1, title: 'Nightly run 1' }),
    makeRun({
      id: 'run-2',
      runNumber: 2,
      title: 'Nightly run 2',
      scheduledFor: 20,
      createdAt: 20,
      status: 'dispatch_failed'
    })
  ].map(projectAutomationRunsDashboardRun)
  const english: Translate = (_key, fallback, options) =>
    fallback.replace('{{number}}', String(options?.number))
  const entriesFor = (t: Translate = english) =>
    buildAutomationRunsDashboardEntries([row], new Map([[row.key, runs]]), t)
  const matching = (
    entries: ReturnType<typeof entriesFor>,
    query: string,
    status: AutomationRunsStatusFilter = 'all',
    hostKeys: string[] = []
  ) =>
    filterAutomationRunsDashboardEntries({ entries, query, status, hostKeys }).map(
      ({ run }) => run.id
    )

  it('matches the rendered run number without losing the stored title, name or host matches', () => {
    const entries = entriesFor()
    expect(matching(entries, 'Run #2')).toEqual(['run-2'])
    expect(matching(entries, 'Run 2')).toEqual(['run-2'])
    expect(matching(entries, 'Nightly')).toEqual(['run-2', 'run-1'])
    expect(matching(entries, 'This computer')).toEqual(['run-2', 'run-1'])
    expect(matching(entries, 'Run #2', 'failed')).toEqual(['run-2'])
    expect(matching(entries, 'Run #2', 'successful')).toEqual([])
    expect(matching(entries, 'Run #2', 'all', [getAutomationRunsHostKey(row)])).toEqual(['run-2'])
    expect(matching(entries, 'Run #2', 'all', ['missing'])).toEqual([])
  })

  it('indexes the localized identity supplied by the current translation scope', () => {
    const t: Translate = (_key, _fallback, options) => `Ejecución #${String(options?.number)}`
    const entries = entriesFor(t)
    expect(matching(entries, 'Ejecución #2')).toEqual(['run-2'])
    expect(matching(entries, 'ejecucion #2')).toEqual(['run-2'])
    expect(matching(entries, 'Run 2')).toEqual(['run-2'])
  })
})
