import { describe, expect, it } from 'vitest'
import { PANE_OWNER_UNASKED_DAEMON_ERROR } from '../../../../shared/terminal/pty/lifecycle/pane-owner-unasked-daemon'
import { mapRuntimeError } from './rpc-response'

// Released clients replace only this exact code, and quitting them cannot reach this host's daemons.
const RELEASED_CODE = 'terminal_pane_owner_unverified'

describe('the unasked-daemon hold over the runtime wire', () => {
  it('reaches a remote client as the code every released client knows', () => {
    expect(
      mapRuntimeError('req', { runtimeId: 'rt' }, new Error(PANE_OWNER_UNASKED_DAEMON_ERROR)).error
    ).toEqual({ code: 'runtime_error', message: RELEASED_CODE })
  })

  it('rewrites the code inside a wrapped message too', () => {
    const wrapped = new Error(`pane start failed: ${PANE_OWNER_UNASKED_DAEMON_ERROR}`)
    expect(mapRuntimeError('req', { runtimeId: 'rt' }, wrapped).error.message).toBe(
      `pane start failed: ${RELEASED_CODE}`
    )
  })
})
