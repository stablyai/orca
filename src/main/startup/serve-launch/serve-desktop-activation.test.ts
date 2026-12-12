import { expect, it, vi } from 'vitest'
import {
  createServeDesktopActivationGate,
  SERVE_OWN_VIRTUAL_DISPLAY_BLOCKED_REASON,
  settleServeDesktopActivation
} from './serve-desktop-activation'

function settleWithQueuedActivation(onOwnVirtualDisplay: boolean) {
  const activateWindow = vi.fn()
  const blockedReasons: string[] = []
  const gate = createServeDesktopActivationGate({
    initialState: 'initializing',
    activateWindow,
    onBlocked: (reason) => blockedReasons.push(reason)
  })
  // A second app launch on the same profile asks the running serve for its window.
  gate.requestActivation()
  settleServeDesktopActivation(gate, { hasPersistentPtyProvider: true, onOwnVirtualDisplay })
  gate.requestActivation()
  return {
    state: gate.getState(),
    windowOpens: activateWindow.mock.calls.length,
    blockedReasons
  }
}

it('never opens a window on the Xvfb serve started for itself', () => {
  expect(settleWithQueuedActivation(true)).toEqual({
    state: 'blocked',
    windowOpens: 0,
    blockedReasons: [
      SERVE_OWN_VIRTUAL_DISPLAY_BLOCKED_REASON,
      SERVE_OWN_VIRTUAL_DISPLAY_BLOCKED_REASON
    ]
  })
  expect(settleWithQueuedActivation(false)).toEqual({
    state: 'ready',
    windowOpens: 2,
    blockedReasons: []
  })
})
