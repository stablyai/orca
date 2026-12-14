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

it("a failed root's error rides the pane's Idle once when another root ends last", () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the source declares exactly these bindings.
  const state = new Function(
    `${getStatusPluginRuntimeStateSource().join('\n')}\nreturn { turnErrorBySessionID, takeTurnError }`
  )() as {
    turnErrorBySessionID: Map<string, { sent: boolean; fields: Record<string, unknown> }>
    takeTurnError(sessionID: string): Record<string, unknown> | undefined
  }
  const quota = { root_state: 'done', root_turn_error_name: 'provider.quota' }
  state.turnErrorBySessionID.set('a', { sent: false, fields: quota })
  expect(state.takeTurnError('b')).toEqual(quota)
  expect(state.takeTurnError('b')).toBeUndefined()
  state.turnErrorBySessionID.set('c', { sent: false, fields: quota })
  // A root's own error stays until its next turn starts, so repeated Idles keep it.
  expect(state.takeTurnError('c')).toEqual(quota)
  expect(state.takeTurnError('c')).toEqual(quota)
  // Once its own Idle carried it, a later clean root's Idle never repeats it.
  expect(state.takeTurnError('d')).toBeUndefined()
  // A pane Idle that carried one failure retires every other pending one too.
  state.turnErrorBySessionID.set('e', { sent: false, fields: quota })
  state.turnErrorBySessionID.set('f', { sent: false, fields: quota })
  expect(state.takeTurnError('f')).toEqual(quota)
  expect(state.takeTurnError('g')).toBeUndefined()
})
