import { afterEach, expect, it, vi } from 'vitest'
import { getStatusPluginRuntimeStateSource } from '../opencode/status-hooks/plugin-source/status-plugin-runtime-state-source'
import { getTuiTurnVerdictHoldSource } from './status-plugin-tui-verdict-source'

// The plugins run inside OpenCode; these load their real source the same way.
type VerdictHold = {
  observe(type: string, root: string, error?: { type: string }): void
  holds(level: { root: string; rootFields: Record<string, unknown> }): boolean
}

afterEach(() => {
  vi.useRealTimers()
})

it('two stopped roots awaiting verdicts hold Idle for one window, not one each', () => {
  vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the source defines exactly this factory.
  const create = new Function(
    `${getTuiTurnVerdictHoldSource().join('\n')}\nreturn createTurnVerdictHold`
  )() as (running: (root: string) => boolean) => VerdictHold
  const hold = create(() => false)
  hold.observe('session.execution.started', 'a')
  hold.observe('session.execution.started', 'b')
  const idle = { root: '', rootFields: {} }
  expect(hold.holds(idle)).toBe(true)
  vi.setSystemTime(1_002_001)
  expect(hold.holds(idle)).toBe(false)
})

it("the pane's Idle carries the newest failed root turn since the last Idle, once", () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the source declares exactly these bindings.
  const state = new Function(
    `${getStatusPluginRuntimeStateSource().join('\n')}\nreturn { turnErrorBySessionID, takeTurnError, pending(props, delivered) { desiredStatus = 'idle'; statusDeliveryDirty = true; desiredStatusKey = 'idle:a'; deliveredStatusKey = delivered ? 'idle:a' : 'busy:a'; desiredStatusProperties = props } }`
  )() as {
    turnErrorBySessionID: Map<string, { sent: boolean; fields: Record<string, unknown> }>
    takeTurnError(preferredSessionID?: string): Record<string, unknown> | undefined
    pending(props: Record<string, unknown>, delivered: boolean): void
  }
  const quota = { root_state: 'done', root_turn_error_name: 'provider.quota' }
  const rateLimit = { ...quota, root_turn_error_name: 'provider.rate-limit' }
  // A failed while B ran: the pane's Idle when B ends carries A's failure, and only once.
  state.turnErrorBySessionID.set('a', { sent: false, fields: quota })
  expect(state.takeTurnError()).toEqual(quota)
  expect(state.takeTurnError()).toBeUndefined()
  // A's sent entry lingers until A's next turn; B's newer failure still reaches the next Idle,
  // even when that Idle publishes for A (A's child or prompt was what kept the pane busy).
  state.turnErrorBySessionID.set('b', { sent: false, fields: rateLimit })
  expect(state.takeTurnError('a')).toEqual(rateLimit)
  expect(state.takeTurnError('a')).toBeUndefined()
  // That Idle's post failed and waits to retry: a new Idle before the retry keeps its failure.
  state.pending({ sessionID: 'a', ...rateLimit }, false)
  expect(state.takeTurnError('a')).toEqual(rateLimit)
  // Once that Idle landed, a later re-post (another instance closing) goes out clean.
  state.pending({ sessionID: 'a', ...rateLimit }, true)
  expect(state.takeTurnError('a')).toBeUndefined()
})
