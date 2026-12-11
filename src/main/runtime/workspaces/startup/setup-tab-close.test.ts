import { describe, expect, it, vi } from 'vitest'
import { closeFinishedSetupTab, type SetupTabCloseHost } from './setup-tab-close'

const at = { worktreeId: 'wt', tabId: 'tab', leafId: 'leaf' }

function host(overrides: Partial<SetupTabCloseHost> = {}) {
  const close = vi.fn(async () => undefined)
  const value: SetupTabCloseHost = {
    locate: () => at,
    isSinglePane: () => true,
    isPinned: () => false,
    countOtherTabs: () => 1,
    close,
    ...overrides
  }
  return { value, close }
}

describe('closeFinishedSetupTab', () => {
  it('closes a single-pane unpinned tab that has company', async () => {
    const { value, close } = host()
    await expect(closeFinishedSetupTab(value, 'pty')).resolves.toBe('closed')
    expect(close).toHaveBeenCalledWith(at)
  })

  it.each([
    ['its PTY has no tab', { locate: () => null }],
    ['it is split', { isSinglePane: () => false }],
    ['it is pinned', { isPinned: () => true }],
    ['it is the only tab, chats and editors included', { countOtherTabs: () => 0 }]
  ])('keeps it when %s', async (_name, overrides) => {
    const { value, close } = host(overrides)
    await expect(closeFinishedSetupTab(value, 'pty')).resolves.toBe('kept')
    expect(close).not.toHaveBeenCalled()
  })
})
