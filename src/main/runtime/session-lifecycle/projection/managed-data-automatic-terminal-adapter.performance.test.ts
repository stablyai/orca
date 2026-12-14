import { expect, it, vi } from 'vitest'
import { createManagedDataAutomaticTerminalAdapter } from './managed-data-automatic-terminal-adapter'

// Guards #65895: every OpenCode turn end while a profile cools reads the selected profile.
it('reads the profile list once until it changes, also when the user own store is selected', () => {
  let changed = (): void => {}
  const service = {
    list: vi.fn(() => ({ accounts: [], activeAccountId: null })),
    onChanged: (listener: () => void) => {
      changed = listener
      return () => {}
    }
  }
  const terminal = createManagedDataAutomaticTerminalAdapter(
    'opencode',
    ['opencode'],
    () => null,
    {
      paneOfPty: () => ({ paneKey: null }),
      getAgentStatusRowsForPane: () => [],
      snapshotAgyHostPtys: () => []
    },
    () => service
  )
  for (let turn = 0; turn < 1_000; turn++) {
    expect(terminal.hostAccount()).toBeNull()
  }
  expect(service.list).toHaveBeenCalledTimes(1)
  changed()
  terminal.hostAccount()
  expect(service.list).toHaveBeenCalledTimes(2)
})
