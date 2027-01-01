import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { normalizeLoadedUiState } from './normalize-loaded-ui-state'

function normalize(parsed: PersistedState) {
  const defaults = getDefaultPersistedState('/home/test')
  const markNeedsSave = vi.fn()
  const ui = normalizeLoadedUiState(
    parsed,
    defaults,
    parsed.onboarding,
    false,
    false,
    markNeedsSave
  )
  return { ui, markNeedsSave }
}

describe('normalizeLoadedUiState right sidebar per-workspace fields', () => {
  it('defaults to an empty map and an off switch', () => {
    const parsed = getDefaultPersistedState('/home/test')
    const { ui } = normalize(parsed)
    expect(ui.rightSidebarStateByWorktree).toEqual({})
    expect(ui.rightSidebarStatePerWorkspace).toBe(false)
  })

  it('keeps well-formed entries and the switch', () => {
    const baseline = normalize(getDefaultPersistedState('/home/test')).markNeedsSave.mock.calls
      .length
    const parsed = getDefaultPersistedState('/home/test')
    parsed.ui = {
      ...parsed.ui,
      rightSidebarStateByWorktree: { 'wt-a': { open: true, tab: 'vault', width: 300 } },
      rightSidebarStatePerWorkspace: true
    }
    const { ui, markNeedsSave } = normalize(parsed)
    expect(ui.rightSidebarStateByWorktree).toEqual({
      'wt-a': { open: true, tab: 'vault', width: 300 }
    })
    expect(ui.rightSidebarStatePerWorkspace).toBe(true)
    expect(markNeedsSave.mock.calls.length).toBe(baseline)
  })

  it('drops unreadable entries and asks for a save', () => {
    const baseline = normalize(getDefaultPersistedState('/home/test')).markNeedsSave.mock.calls
      .length
    const parsed = getDefaultPersistedState('/home/test')
    parsed.ui = {
      ...parsed.ui,
      rightSidebarStateByWorktree: JSON.parse(
        '{"wt-a":{"open":false,"tab":"source-control"},"wt-b":{"open":"yes"}}'
      )
    }
    const { ui, markNeedsSave } = normalize(parsed)
    expect(ui.rightSidebarStateByWorktree).toEqual({
      'wt-a': { open: false, tab: 'source-control' }
    })
    expect(markNeedsSave.mock.calls.length).toBeGreaterThan(baseline)
  })
})
