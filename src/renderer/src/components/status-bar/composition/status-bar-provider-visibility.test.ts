import { expect, it } from 'vitest'
import {
  getAntigravityStatusBarToggleAction,
  isAntigravityStatusBarAvailable,
  isAntigravityStatusBarToggleChecked
} from './status-bar-provider-visibility'

const states = [true, false].flatMap((antigravityUsageEnabled) =>
  [true, false].map((itemVisible) => ({ antigravityUsageEnabled, itemVisible }))
)

it('never changes or requests this device opt-in from a remote-owned Antigravity toggle', () => {
  for (const state of states) {
    const remote = { ...state, remoteOwned: true }
    expect(getAntigravityStatusBarToggleAction(remote)).toBe('toggle-item')
    expect(isAntigravityStatusBarToggleChecked(remote)).toBe(state.itemVisible)
  }
})

it('gates local Antigravity usage behind consent and stops polling when the item is hidden', () => {
  const action = (antigravityUsageEnabled: boolean, itemVisible: boolean) =>
    getAntigravityStatusBarToggleAction({
      remoteOwned: false,
      antigravityUsageEnabled,
      itemVisible
    })
  expect(action(false, false)).toBe('request-enable')
  expect(action(false, true)).toBe('request-enable')
  expect(action(true, true)).toBe('disable-and-hide')
  expect(action(true, false)).toBe('toggle-item')
})

it('keeps Antigravity available when locally opted in or when usage data is configured, even if CLI detection missed it', () => {
  expect(
    isAntigravityStatusBarAvailable({
      cliAvailable: false,
      remoteOwned: false,
      antigravityUsageEnabled: false,
      antigravity: null
    })
  ).toBe(false)
  expect(
    isAntigravityStatusBarAvailable({
      cliAvailable: false,
      remoteOwned: false,
      antigravityUsageEnabled: true,
      antigravity: null
    })
  ).toBe(true)
  expect(
    isAntigravityStatusBarAvailable({
      cliAvailable: false,
      remoteOwned: true,
      antigravityUsageEnabled: false,
      antigravity: {
        provider: 'antigravity',
        session: null,
        weekly: { usedPercent: 25, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
        updatedAt: 1_700_000_000_000,
        error: null,
        status: 'ok'
      }
    })
  ).toBe(true)
})
