import { describe, expect, it } from 'vitest'
import type { JiraProject } from '../../../../../../shared/jira/jira-types'
import { filterJiraProjectPickerProjects } from './jira-project-picker-filter'

describe('filterJiraProjectPickerProjects', () => {
  it('matches NFD-stored project names with NFC and ASCII queries', () => {
    const projects: JiraProject[] = [
      { id: 'p1', key: 'CAF', name: 'Café'.normalize('NFD') },
      { id: 'p2', key: 'OPS', name: 'Operations' }
    ]
    const ids = (query: string): string[] =>
      filterJiraProjectPickerProjects({ projects, query, includeSiteName: false }).map(
        (project) => project.id
      )

    expect(ids('café'.normalize('NFC'))).toEqual(['p1'])
    expect(ids('cafe')).toEqual(['p1'])
  })
})
