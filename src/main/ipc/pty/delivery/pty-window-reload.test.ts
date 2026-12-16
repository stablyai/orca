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
import { getLocalPtyProvider, setLocalPtyProvider } from '../provider/registry'
import { setPtyHostBindings } from '../pty-host-bindings'
import { attachMainPtyWindow, disposePtyIpc } from '../register-handlers'
import { FakeWindow, setupInstalledPtyHarness } from './pty-window-holder-test-harness'

it('sweeps old fallback terminals only for the reloading window', () => {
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
  try {
    setLocalPtyProvider(provider)
    attachMainPtyWindow(main.asDelivery())
    for (const id of ['main', 'other']) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup retires the stub before any OS signal.
      ptyProcesses.set(id, {} as IPty)
      ptyLoadGeneration.set(id, getLoadGeneration())
      ptyCleanupCallbacks.set(id, () => clearPtyState(id))
    }
    expect(session.movePtyToWindow('other', other.asDelivery())).toBe(true)
    main.webContents.emit('did-finish-load')
    main.webContents.emit('did-finish-load')
    expect(fallback.hasPty('main')).toBe(false)
    expect(fallback.hasPty('other')).toBe(true)
  } finally {
    clearPtyState('main')
    clearPtyState('other')
    resetLoadGeneration()
    provider.dispose()
    disposePtyIpc()
    setPtyHostBindings({})
    setLocalPtyProvider(original)
  }
})
