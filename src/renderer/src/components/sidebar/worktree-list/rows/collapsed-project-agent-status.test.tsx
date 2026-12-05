// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'

const summary = vi.hoisted((): { exceptions: unknown[] } => ({ exceptions: [] }))
vi.mock('../../workspace-card/slots/worktree-card-slot-rollup', () => ({
  useLineageSlotSummary: () => summary
}))
vi.mock('../../workspace-card/surface/worktree-card-lineage-lane-status', () => ({
  lineageLaneStatus: () => null
}))

const { CollapsedProjectAgentStatus, projectHeaderAriaProps } =
  await import('./CollapsedProjectAgentStatus')

afterEach(cleanup)

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the status reads only the key, host and collapsed identities.
const collapsed = {
  key: 'repo:app',
  collapsedWorktreeIdentities: new Map()
} as unknown as GroupHeaderRow
const host = { label: 'box', detail: 'ssh box' }

it('keeps the host detail the description names while no agent needs attention', () => {
  const { container } = render(<CollapsedProjectAgentStatus row={collapsed} hostContext={host} />)
  const [, hostDetailId] = projectHeaderAriaProps(collapsed, 'App', host)[
    'aria-describedby'
  ]!.split(' ')

  expect(container.querySelector(`[id="${hostDetailId}"]`)?.textContent).toBe('ssh box')
})

it('names only elements that exist while no agent needs attention', () => {
  const { container } = render(<CollapsedProjectAgentStatus row={collapsed} hostContext={host} />)
  const ids = projectHeaderAriaProps(collapsed, 'App', host)['aria-describedby']!.split(' ')

  expect(ids).toHaveLength(2)
  for (const id of ids) {
    expect(container.querySelector(`[id="${id}"]`)).not.toBeNull()
  }
})

it('names the empty status target alone when the host adds no detail', () => {
  const plain = { label: 'box', detail: 'box' }
  const { container } = render(<CollapsedProjectAgentStatus row={collapsed} hostContext={plain} />)
  const [statusId] = projectHeaderAriaProps(collapsed, 'App', plain)['aria-describedby']!.split(' ')

  expect(container.querySelector(`[id="${statusId}"]`)?.textContent).toBe('')
})
