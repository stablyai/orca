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
    const host = { label: 'box', detail: 'box' }
    expect(projectHeaderAriaProps(header(true), 'App', host)['aria-label']).toBe('App — box')
  })

  it("leaves no description key on an expanded header, so the host tooltip's own stays", () => {
    expect(projectHeaderAriaProps(header(false), 'App', undefined)).toEqual({})
    expect(
      projectHeaderAriaProps(header(false), 'App', { label: 'box', detail: 'ssh box' })
    ).toEqual({ 'aria-label': 'App — box' })
  })

  it("describes a collapsed header by its status and the host tooltip's detail", () => {
    const props = projectHeaderAriaProps(header(true), 'App', { label: 'box', detail: 'ssh box' })
    expect(props['aria-describedby']?.split(' ')).toEqual([
      expect.stringMatching(/-agent-status$/),
      expect.stringMatching(/-host-detail$/)
    ])
  })
})
