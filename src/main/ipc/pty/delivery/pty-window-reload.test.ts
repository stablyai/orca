import type { IPty } from 'node-pty'
import { expect, it } from 'vitest'
import { DaemonPtyAdapter } from '../../../daemon/providers/adapter/daemon-pty-adapter'
import { DegradedDaemonPtyProvider } from '../../../daemon/providers/routing/degraded-daemon-pty-provider'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import {
  clearPtyState,
  getLoadGeneration,
  ptyCleanupCallbacks,
  ptyLoadGeneration,
  ptyProcesses,
  resetLoadGeneration
} from '../../../providers/local-pty/local-pty-provider-state'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { setPtyHostBindings } from '../../../runtime/terminal/pty/pty-host-bindings'
import { attachMainPtyWindow, disposePtyIpc } from '../register-handlers'
import { FakeWindow, setupInstalledPtyHarness } from './pty-window-holder-test-harness'

it('sweeps only fallback terminals the reloading window did not reattach after recovery', async () => {
  const original = getLocalPtyProvider()
  const main = new FakeWindow()
  const other = new FakeWindow()
  const { session } = setupInstalledPtyHarness([main, other])
  const fallback = new LocalPtyProvider()
  const provider = new DegradedDaemonPtyProvider({
    current: new DaemonPtyAdapter({ socketPath: 'unused', tokenPath: 'unused' }),
    legacy: [],
    fallback
  })
  const ids = ['orphan', 'restored', 'direct', 'other']
  try {
    setLocalPtyProvider(provider)
    let recovering = true
    attachMainPtyWindow(main.asDelivery(), { isRecoveryReloadInFlight: () => recovering })
    for (const id of ids) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup retires the stub before any OS signal.
      ptyProcesses.set(id, { pid: 487, resize: () => {} } as unknown as IPty)
      ptyLoadGeneration.set(id, getLoadGeneration())
      ptyCleanupCallbacks.set(id, () => clearPtyState(id))
    }
    expect(session.movePtyToWindow('other', other.asDelivery())).toBe(true)
    expect(provider.hasPty('restored')).toBe(true)

    main.webContents.emit('did-finish-load')
    recovering = false
    expect(provider.hasPty('orphan')).toBe(true)
    const result = await provider.spawn({
      sessionId: 'restored',
      attachOnly: true,
      cols: 80,
      rows: 24
    })
    expect(result.isReattach).toBe(true)
    await fallback.attach('direct')

    main.webContents.emit('did-finish-load')
    expect(fallback.hasPty('orphan')).toBe(false)
    expect(fallback.hasPty('restored')).toBe(true)
    expect(fallback.hasPty('direct')).toBe(true)
    expect(fallback.hasPty('other')).toBe(true)
    await fallback.attach('orphan')
    expect(ptyLoadGeneration.has('orphan')).toBe(false)
  } finally {
    for (const id of ids) {
      clearPtyState(id)
    }
    resetLoadGeneration()
    provider.dispose()
    disposePtyIpc()
    setPtyHostBindings({})
    setLocalPtyProvider(original)
  }
})
