import { describe, expect, it } from 'vitest'
import { EmulatorSessionRegistry } from '../../emulator/emulator-session-registry'
import { emulatorBindingKey } from '../../../shared/emulator/emulator-pane-binding'
import { resolveEmulatorCleanupBindingId } from './emulator-cleanup-binding'

const gone = async (): Promise<string> => {
  throw new Error('selector_not_found')
}

describe('cleanup of a removed workspace', () => {
  it('stops only a registered binding, and only for managed cleanup', async () => {
    const registry = new EmulatorSessionRegistry()
    const pane = emulatorBindingKey('wt-removed', 'tab-2')
    registry.registerActive(pane, {
      deviceUdid: 'IOS-1',
      streamUrl: 'http://127.0.0.1/s',
      wsUrl: ''
    })

    await expect(
      resolveEmulatorCleanupBindingId(gone, registry, {
        worktree: 'id:wt-removed',
        pane: 'tab-2',
        managedOnly: true
      })
    ).resolves.toBe(pane)
    await expect(
      resolveEmulatorCleanupBindingId(gone, registry, { worktree: 'wt-removed', pane: 'tab-2' })
    ).rejects.toThrow('selector_not_found')
    await expect(
      resolveEmulatorCleanupBindingId(gone, registry, { worktree: 'wt-other', managedOnly: true })
    ).rejects.toThrow('selector_not_found')
  })
})
