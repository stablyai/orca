import { describe, expect, it } from 'vitest'
import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'
import { projectHeaderAriaProps } from './CollapsedProjectAgentStatus'

function header(collapsed: boolean): GroupHeaderRow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the aria props read only the key and the collapsed identities.
  return {
    key: 'repo:app',
    ...(collapsed ? { collapsedWorktreeIdentities: new Map() } : {})
  } as unknown as GroupHeaderRow
}

describe('projectHeaderAriaProps', () => {
  it('names a collapsed header by its project only, leaving the status to the description', () => {
    const props = projectHeaderAriaProps(header(true), 'App', undefined)
    expect(props['aria-label']).toBe('App')
    expect(props['aria-describedby']).toMatch(/-agent-status$/)
  })

  it('keeps the host in the name when the header carries one', () => {
    expect(projectHeaderAriaProps(header(true), 'App', { label: 'box' })['aria-label']).toBe(
      'App — box'
    )
  })

  it('leaves an expanded header named by its content', () => {
    expect(projectHeaderAriaProps(header(false), 'App', undefined)).toEqual({
      'aria-label': undefined,
      'aria-describedby': undefined
    })
  })
})
