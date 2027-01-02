import { describe, expect, it, vi } from 'vitest'
import { createSystemdStoppingReader } from './systemd-stopping-state'
import type { TerminalScopeAsyncRunner } from './terminal-slice-binding'

/** systemctl exits 1 for every state but `running`. */
function systemd(states: { user: string; system: string }) {
  return vi.fn<TerminalScopeAsyncRunner>(async (_program, args) => {
    const state = args.includes('--user') ? states.user : states.system
    if (!state) {
      throw new Error('Failed to connect to bus')
    }
    return { code: state === 'running' ? 0 : 1, timedOut: false, stdout: `${state}\n` }
  })
}

describe('createSystemdStoppingReader', () => {
  it.each([
    ['stopping', 'running', true],
    // The user manager is already gone.
    ['', 'stopping', true],
    ['degraded', 'running', false],
    ['', '', false]
  ])('user manager %j, system manager %j: %s', async (user, system, stopping) => {
    expect(await createSystemdStoppingReader(systemd({ user, system }))()).toBe(stopping)
  })

  it('answers an exit that lands mid-read from a later read, shared by its burst', async () => {
    const states = { user: 'running', system: 'running' }
    const answer = systemd(states)
    const firstRead = Promise.withResolvers<void>()
    const run = vi.fn<TerminalScopeAsyncRunner>(async (...call) => {
      const result = await answer(...call)
      await firstRead.promise
      return result
    })
    const read = createSystemdStoppingReader(run)
    const before = read()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))

    states.user = 'stopping'
    const burst = [read(), read(), read()]
    firstRead.resolve()

    expect(await before).toBe(false)
    expect(await Promise.all(burst)).toEqual([true, true, true])
    expect(run).toHaveBeenCalledTimes(4)
  })
})
