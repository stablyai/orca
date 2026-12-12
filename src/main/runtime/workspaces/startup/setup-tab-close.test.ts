import { describe, expect, it } from 'vitest'
import {
  closeFinishedSetupTab,
  type SetupTabCloseHost,
  type SetupTabLocation
} from './setup-tab-close'

const at = { worktreeId: 'wt', tabId: 'tab', leafId: 'leaf' }

function host(overrides: Partial<SetupTabCloseHost> = {}) {
  const closed: SetupTabLocation[] = []
  const value: SetupTabCloseHost = {
    locate: () => at,
    isSinglePane: () => true,
    isPinned: () => false,
    countOtherTabs: () => 1,
    close: async (location) => {
      closed.push(location)
    },
    ...overrides
  }
  return { value, closed }
}

describe('closeFinishedSetupTab', () => {
  it('closes a single-pane unpinned tab that has company', async () => {
    const { value, closed } = host()
    await expect(closeFinishedSetupTab(value, 'pty')).resolves.toBe('closed')
    expect(closed).toEqual([at])
  })

  it.each([
    ['its PTY has no tab', { locate: () => null }],
    ['it is split', { isSinglePane: () => false }],
    ['it is pinned', { isPinned: () => true }],
    ['it is the only tab, chats and editors included', { countOtherTabs: () => 0 }]
  ])('keeps it when %s', async (_name, overrides) => {
    const { value, closed } = host(overrides)
    await expect(closeFinishedSetupTab(value, 'pty')).resolves.toBe('kept')
    expect(closed).toEqual([])
  })
})
