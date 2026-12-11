import { expect, it, vi } from 'vitest'
import {
  createServeDesktopActivationGate,
  settleServeDesktopActivation
} from './serve-desktop-activation'

function settleWithQueuedActivation(onOwnVirtualDisplay: boolean) {
  const activateWindow = vi.fn()
  const gate = createServeDesktopActivationGate({ initialState: 'initializing', activateWindow })
  // A second app launch on the same profile asks the running serve for its window.
  gate.requestActivation()
  settleServeDesktopActivation(gate, { hasPersistentPtyProvider: true, onOwnVirtualDisplay })
  gate.requestActivation()
  return { state: gate.getState(), windowOpens: activateWindow.mock.calls.length }
}

it('never opens a window on the Xvfb serve started for itself', () => {
  expect(settleWithQueuedActivation(true)).toEqual({ state: 'blocked', windowOpens: 0 })
  expect(settleWithQueuedActivation(false)).toEqual({ state: 'ready', windowOpens: 2 })
})
