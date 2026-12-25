// A keyboard or switcher tab pick is the user's act on its workspace, as a tab click is, so it may start a stopped WSL distro.
import { expect, it, vi } from 'vitest'

vi.mock('@/lib/workspace/tabs/cycled-tab-owner-activation', () => ({
  activateCycledTabOnOwner: () => {}
}))

import { activateCyclableTab } from './ipc-tab-switch'
import { lastUserWorkspaceSwitchAt } from '@/lib/workspace/activation/workspace-switch-user-act'

it("notes the user's switch to the workspace whose tab the keyboard activates", () => {
  const store = {
    activeWorktreeId: 'wt-keyboard',
    setActiveTab: vi.fn(),
    activateTab: vi.fn(),
    setActiveTabType: vi.fn()
  }

  activateCyclableTab(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a terminal pick reads only these fields.
    store as unknown as Parameters<typeof activateCyclableTab>[0],
    { type: 'terminal', id: 'tab-1', tabId: 'tab-1' }
  )

  expect(lastUserWorkspaceSwitchAt('wt-keyboard')).toEqual(expect.any(Number))
})
