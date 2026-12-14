import { afterEach, expect, it, vi } from 'vitest'
import { getStatusPluginDeliverySource } from '../opencode/status-hooks/plugin-source/status-plugin-delivery-source'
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

it("the pane's Idle carries the newest failed root turn once, and keeps it until Orca receives it", async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sources declare exactly these bindings.
  const plugin = new Function(
    [
      ...getStatusPluginRuntimeStateSource(),
      ...getStatusPluginDeliverySource(),
      'let postSucceeds = false;',
      'const posted = [];',
      'function hookEndpointKey() { return "endpoint"; }',
      'async function post(name, properties) { posted.push({ name, ...properties }); return postSucceeds; }',
      'activeFactoryIDs.add(1);',
      'return {',
      '  turnErrorBySessionID, takeTurnError, posted, clearStatusRetry,',
      '  postSucceeds(value) { postSucceeds = value; },',
      '  busy(sessionID) { return setDeliveryTarget("busy", "busy:" + sessionID, "SessionBusy", { sessionID }, 1); },',
      '  idle(sessionID) { return setDeliveryTarget("idle", "idle:" + sessionID, "SessionIdle", { sessionID, ...takeTurnError() }, 1); },',
      '};'
    ].join('\n')
  )() as {
    turnErrorBySessionID: Map<string, { sent: boolean; fields: Record<string, unknown> }>
    takeTurnError(): Record<string, unknown> | undefined
    posted: Record<string, unknown>[]
    clearStatusRetry(): void
    postSucceeds(value: boolean): void
    idle(sessionID: string): Promise<void>
    busy(sessionID: string): Promise<void>
  }
  const quota = { root_state: 'done', root_turn_error_name: 'provider.quota' }
  const rateLimit = { ...quota, root_turn_error_name: 'provider.rate-limit' }
  try {
    // A failed while B ran; B's Idle carries A's failure, but its post fails.
    plugin.turnErrorBySessionID.set('a', { sent: false, fields: quota })
    await plugin.idle('b')
    // Another Idle replaces it before the retry: it still carries A's failure, and this one lands.
    plugin.postSucceeds(true)
    await plugin.idle('a')
    expect(plugin.posted.map((p) => p.root_turn_error_name)).toEqual([
      'provider.quota',
      'provider.quota'
    ])
    // Orca has it now, so a later clean root's Idle goes out clean.
    await plugin.idle('c')
    expect(plugin.posted.at(-1)).toEqual({ name: 'SessionIdle', sessionID: 'c' })
    // A newer failure still reaches the next Idle even with A's sent entry still kept.
    plugin.turnErrorBySessionID.set('b', { sent: false, fields: rateLimit })
    await plugin.idle('a')
    expect(plugin.posted.at(-1)).toEqual({ name: 'SessionIdle', sessionID: 'a', ...rateLimit })
    // A failed Idle that never lands is superseded once a newer turn's Busy does.
    plugin.turnErrorBySessionID.set('d', { sent: false, fields: quota })
    plugin.postSucceeds(false)
    await plugin.idle('d')
    plugin.postSucceeds(true)
    await plugin.busy('d')
    await plugin.idle('d')
    expect(plugin.posted.at(-1)).toEqual({ name: 'SessionIdle', sessionID: 'd' })
  } finally {
    plugin.clearStatusRetry()
  }
})
