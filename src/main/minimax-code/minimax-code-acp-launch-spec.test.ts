import { describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { MINIMAX_CODE_LAUNCH_SPEC } from './minimax-code-acp-launch-spec'

describe('MINIMAX_CODE_LAUNCH_SPEC', () => {
  it('registers minimax-code as an ACP launch spec for mcode acp', () => {
    expect(acpLaunchSpecFor('minimax-code')).toBe(MINIMAX_CODE_LAUNCH_SPEC)
    expect(MINIMAX_CODE_LAUNCH_SPEC.command).toBe('mcode')
    expect(
      MINIMAX_CODE_LAUNCH_SPEC.args({
        fullAccess: false,
        pluginDirs: []
      })
    ).toEqual(['acp'])
    expect(MINIMAX_CODE_LAUNCH_SPEC.modelDiscovery).toEqual({
      kind: 'session',
      listingNamesConfiguredModel: true
    })
  })

  it('detects MiniMax sign-in errors in the ACP dialect', () => {
    const authRequired = MINIMAX_CODE_LAUNCH_SPEC.dialect.authenticationRequired
    expect(authRequired).toBeDefined()
    expect(authRequired?.({ name: 'AcpAgentError', code: 401, message: 'Unauthorized' })).toBe(true)
    expect(
      authRequired?.({
        name: 'AcpAgentError',
        code: -32000,
        message: 'Sign in to MiniMax to use Agent features. Run `mcode login`, then retry.'
      })
    ).toBe(true)
    expect(authRequired?.({ name: 'AcpAgentError', code: 500, message: 'Internal error' })).toBe(
      false
    )
  })

  it('parses mcode resume arguments so owned sessions can be guarded', () => {
    const parse = MINIMAX_CODE_LAUNCH_SPEC.sessionHistory?.parseResumeArgs
    expect(parse).toBeDefined()
    expect(parse?.(['--continue'])).toEqual({ target: null })
    expect(parse?.(['-c'])).toEqual({ target: null })
    expect(parse?.(['--session'])).toEqual({ target: null })
    expect(parse?.(['--session', 'mvs_123'])).toEqual({ target: 'mvs_123' })
    expect(parse?.(['--session=mvs_456'])).toEqual({ target: 'mvs_456' })
    expect(parse?.(['--model', 'minimax/MiniMax-M4'])).toBeNull()
  })
})
